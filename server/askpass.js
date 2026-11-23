import { randomBytes, timingSafeEqual } from 'node:crypto';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Git (and ssh-keygen) ask for a secret by running the program named in GIT_ASKPASS / SSH_ASKPASS with the question as its
// only argument. Here that program is a small helper that forwards the question to this process over a socket that only the
// current user can open. The secret itself therefore never sits in an environment variable, a command line or a file:
// the process only carries a single-use nonce that is worthless once the job is over.

const HELPER = fileURLToPath(new URL('./askpass-helper.js', import.meta.url));
const SAFE_DIR = /^[A-Za-z0-9._/-]+$/;
const MAX_REQUEST = 2048;
const MAX_PROMPT = 512;
const REQUEST_TIMEOUT_MS = 2000;
const DEFAULT_TTL_MS = 35 * 60_000;
const PROMPT = /^(Username|Password) for 'https:\/\/(?:[^@'/]+@)?([^'/]+)': ?$/;
const USERNAMES = { gitlab: 'oauth2', github: 'x-access-token' };
const PER_KIND = 2;

const quote = (text) => `'${text.replaceAll("'", `'\\''`)}'`;

// Windows has no 0700 folder and no #! scripts, so the pieces that differ by system are plain functions, tested on any system.
// Off by default on Windows until it has been verified there (scripts/verify-windows-askpass.js), then LEGIT_WINDOWS_ASKPASS=1 turns it on.
export const askpassAvailable = ({ platform = process.platform, env = process.env } = {}) => platform !== 'win32' || env.LEGIT_WINDOWS_ASKPASS === '1';

// A named pipe stands in for the socket in the private folder; anyone on the computer can see the name of a pipe, so the
// single-use code that only the git process of the job carries is what keeps it private there.
export const pipePath = (id) => `\\\\.\\pipe\\legit-askpass-${id}`;

// cmd.exe expands % and ! and reads ^ & | < > in a batch file; none of them may be in a path that goes into one
const WINDOWS_PATH = /^[A-Za-z0-9 ._:\\/()-]+$/;
const WINDOWS_PROGRAM_PATH = /^[A-Za-z0-9._:\\/-]+$/;

// The program git or ssh runs for a question: a .cmd on Windows, an sh script elsewhere. It only starts node with the helper.
export function helperScript({ platform = process.platform, nodePath, helperPath }) {
  if (platform === 'win32') {
    if (!WINDOWS_PATH.test(nodePath) || !WINDOWS_PATH.test(helperPath)) throw new Error('A path of the helper has characters askpass cannot use on Windows');
    return { name: 'ask.cmd', mode: 0o700, content: `@echo off\r\n"${nodePath}" "${helperPath}" %*\r\n` };
  }
  return { name: 'ask.sh', mode: 0o700, content: `#!/bin/sh\nexec ${quote(nodePath)} ${quote(helperPath)} "$@"\n` };
}

// Where the helper script may live: git runs the program through a shell and splits an unquoted path on spaces
export const programPathAllowed = (path, platform = process.platform) => (platform === 'win32' ? WINDOWS_PROGRAM_PATH : SAFE_DIR).test(path);

// Answers git's questions with the token of one account, and only for the host that account belongs to
// targets: the hosts (with the account of each) the job may sign in to; one host is the usual case. Every git process of a
// job asks for a login of its own, so a host can have a limit of its own (limit, default two answers of each kind).
// fallback(authority) may name an account for a host nobody knew when the job started (a submodule inside a submodule),
// with at most fallbackLimit answers of each kind for it. The token still only goes to the host that account belongs to.
export function gitPolicy({ hosted, authority, accountId, targets = [{ authority, accountId }], fallback = null, fallbackLimit = PER_KIND }) {
  const known = new Map(targets.map((t) => [t.authority.toLowerCase(), { accountId: t.accountId, limit: t.limit ?? PER_KIND }]));
  const answered = new Map();
  return (prompt) => {
    const match = PROMPT.exec(prompt);
    if (!match) return { refuse: 'prompt' };
    const host = match[2].toLowerCase();
    let entry = known.get(host);
    if (entry === undefined) {
      const id = fallback?.(host) ?? null;
      if (id === null) return { refuse: 'host', host: match[2] };
      entry = { accountId: id, limit: fallbackLimit };
    }
    const id = entry.accountId;
    const key = `${host} ${match[1]}`;
    if ((answered.get(key) ?? 0) >= entry.limit) return { refuse: 'limit' };
    const credential = hosted.credential(id);
    if (!credential) return { refuse: 'account' };
    answered.set(key, (answered.get(key) ?? 0) + 1);
    return { value: match[1] === 'Username' ? USERNAMES[credential.kind] : credential.token };
  };
}

function sameText(a, b) {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

export function createAskpass({ log = () => {}, nodePath = process.execPath, ttlMs = DEFAULT_TTL_MS, platform = process.platform, env = process.env } = {}) {
  const grants = new Set();
  let dir = null;
  let program = null;
  let socket = null;
  let server = null;
  let starting = null;
  const available = askpassAvailable({ platform, env });
  const unix = platform !== 'win32';

  function refuse(grant, reason, host) {
    log({ level: 'warn', event: 'askpass_refused', purpose: grant?.purpose ?? null, job_id: grant?.jobId ?? null, reason, host: typeof host === 'string' ? host.replace(/[^\x20-\x7e]/g, '?').slice(0, 100) : undefined });
    return { ok: false };
  }

  function answer(request) {
    if (request === null || typeof request !== 'object' || typeof request.nonce !== 'string') return refuse(null, 'request');
    let found = null;
    for (const grant of grants) if (sameText(grant.nonce, request.nonce)) found = grant;
    if (!found) return refuse(null, 'unknown_grant');
    if (found.expires < Date.now()) return refuse(found, 'expired');
    if (typeof request.prompt !== 'string' || request.prompt.length > MAX_PROMPT) return refuse(found, 'prompt');
    let result;
    try {
      result = found.answer(request.prompt);
    } catch {
      return refuse(found, 'policy_error');
    }
    if (typeof result?.value === 'string') return { ok: true, value: result.value };
    return refuse(found, result?.refuse ?? 'refused', result?.host);
  }

  function handle(connection) {
    let data = '';
    connection.setEncoding('utf8');
    connection.setTimeout(REQUEST_TIMEOUT_MS, () => connection.destroy());
    connection.on('error', () => connection.destroy());
    connection.on('data', (chunk) => {
      data += chunk;
      if (data.length > MAX_REQUEST) return connection.destroy();
      const end = data.indexOf('\n');
      if (end < 0) return undefined;
      let request = null;
      try {
        request = JSON.parse(data.slice(0, end));
      } catch {
        request = null;
      }
      connection.end(`${JSON.stringify(answer(request))}\n`);
      return undefined;
    });
  }

  async function start() {
    if (!available) throw new Error('Askpass is not available on this system');
    if (server) return;
    starting ??= (async () => {
      const made = mkdtempSync(join(tmpdir(), 'legit-ap-'));
      try {
        if (unix) chmodSync(made, 0o700);
        const helper = helperScript({ platform, nodePath, helperPath: HELPER });
        const script = join(made, helper.name);
        if (!programPathAllowed(script, platform)) throw new Error('The temporary folder path has characters askpass cannot use');
        writeFileSync(script, helper.content, { mode: helper.mode });
        const listener = net.createServer(handle);
        const path = unix ? join(made, 's') : pipePath(randomBytes(16).toString('hex'));
        await new Promise((resolve, reject) => {
          listener.once('error', reject);
          listener.listen(path, resolve);
        });
        listener.unref();
        if (unix) chmodSync(path, 0o600);
        dir = made;
        program = script;
        socket = path;
        server = listener;
      } catch (error) {
        rmSync(made, { recursive: true, force: true });
        throw error;
      }
    })().finally(() => {
      starting = null;
    });
    await starting;
  }

  // answer(prompt) returns { value } or { refuse: reason }. The grant lives until revoked or until ttlMs has passed.
  // The caller sets GIT_ASKPASS or SSH_ASKPASS to program and adds env.
  async function issue({ purpose, answer: policy }) {
    await start();
    const grant = { nonce: randomBytes(16).toString('hex'), purpose, answer: policy, expires: Date.now() + ttlMs, jobId: null };
    grants.add(grant);
    return {
      program,
      env: { LEGIT_ASKPASS_SOCK: socket, LEGIT_ASKPASS_NONCE: grant.nonce },
      attach: (jobId) => {
        grant.jobId = jobId;
      },
      revoke: () => grants.delete(grant),
    };
  }

  function close() {
    grants.clear();
    server?.close();
    server = null;
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = null;
  }

  return { available, issue, close };
}
