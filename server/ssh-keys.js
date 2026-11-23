import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { hostname, userInfo } from 'node:os';
import { join } from 'node:path';
import { FINGERPRINT_LINE, runSsh } from './ssh-run.js';
import { HttpError } from './validate.js';

const TYPES = { ed25519: ['-t', 'ed25519'], rsa: ['-t', 'rsa', '-b', '4096'] };
const NAME = /^id_[a-z0-9_]{1,60}$/;
const PUBLIC_FILE = /^[A-Za-z0-9._-]{1,100}\.pub$/;
const PUBLIC_LINE = /^[a-z0-9@.-]+ [A-Za-z0-9+/=]+(?: [^\x00-\x1f\x7f]{0,200})?$/;
const MAX_KEYS = 50;
const MAX_PUBLIC_BYTES = 16 * 1024;
const KEYGEN_TIMEOUT_MS = 60_000;
const HOST_PAGES = { github: 'https://github.com/settings/keys' };

// Where each host keeps the page to add a key; a connected GitLab account names its own host
const gitlabPage = (host) => `https://${host}/-/user_settings/ssh_keys`;

// ssh-keygen asks for the new passphrase twice; the answers come from the broker, never from its command line
export function passphrasePolicy(passphrase, path) {
  const asked = { first: 0, again: 0 };
  return (prompt) => {
    const first = /^Enter passphrase(?: for "([^"]*)")? \(empty for no passphrase\): ?$/.exec(prompt);
    if (first) {
      if (first[1] !== undefined && first[1] !== path) return { refuse: 'path' };
      asked.first += 1;
      return asked.first > 1 ? { refuse: 'limit' } : { value: passphrase };
    }
    if (/^Enter same passphrase again: ?$/.test(prompt)) {
      asked.again += 1;
      return asked.again > 1 ? { refuse: 'limit' } : { value: passphrase };
    }
    return { refuse: 'prompt' };
  };
}

// ssh-add asks once for the passphrase of the key it was given; no other question is answered
export function agentPolicy(passphrase, path) {
  let answered = false;
  return (prompt) => {
    const match = /^Enter passphrase for (?:"(.*)"|(.*)): ?$/.exec(prompt);
    if (!match) return { refuse: 'prompt' };
    if ((match[1] ?? match[2]) !== path) return { refuse: 'path' };
    if (answered) return { refuse: 'limit' };
    answered = true;
    return { value: passphrase };
  };
}

const keygen = (args, options) => runSsh('ssh-keygen', args, options);

export function sshKeysRoutes({ home, canOpen = false, opener = null, hosted = null, askpass = null, log = () => {}, platform = process.platform }) {
  const dir = join(home, '.ssh');
  let busy = false;

  const requireLocal = () => {
    if (!canOpen) throw new HttpError(403, 'SSH keys can only be managed when Legit runs on your own computer');
  };

  async function describe(name) {
    const file = join(dir, name);
    const info = lstatSync(file, { throwIfNoEntry: false });
    if (!info?.isFile() || info.size > MAX_PUBLIC_BYTES) return null;
    const line = readFileSync(file, 'utf8').split('\n')[0].trim();
    if (!PUBLIC_LINE.test(line)) return null;
    const printed = await keygen(['-l', '-f', file]);
    const match = printed.code === 0 ? FINGERPRINT_LINE.exec(printed.stdout.trim()) : null;
    if (!match) return null;
    const base = name.slice(0, -4);
    const comment = line.split(' ').slice(2).join(' ');
    return { name: base, type: match[3].toLowerCase(), bits: Number(match[1]), fingerprint: match[2], comment, publicKey: line, hasPrivate: existsSync(join(dir, base)) };
  }

  // The agent Legit's own environment points to; Legit never starts one. Fingerprints only, from ssh-add -l.
  // OpenSSH for Windows reaches its agent through a default named pipe, so there SSH_AUTH_SOCK is not needed
  const toolEnv = ({ agent = true } = {}) => ({ HOME: home, ...(platform === 'win32' ? { USERPROFILE: home } : {}), ...(agent && process.env.SSH_AUTH_SOCK ? { SSH_AUTH_SOCK: process.env.SSH_AUTH_SOCK } : {}) });

  async function agentState() {
    if (platform !== 'win32' && !process.env.SSH_AUTH_SOCK) return { available: false, fingerprints: new Set() };
    const listed = await runSsh('ssh-add', ['-l'], { env: toolEnv() }).catch(() => ({ code: 2, stdout: '' }));
    if (listed.code !== 0 && listed.code !== 1) return { available: false, fingerprints: new Set() };
    const fingerprints = new Set(listed.stdout.split('\n').map((line) => FINGERPRINT_LINE.exec(line.trim())?.[2]).filter(Boolean));
    return { available: true, fingerprints };
  }

  async function list() {
    if (!existsSync(dir)) return [];
    const names = readdirSync(dir).filter((n) => PUBLIC_FILE.test(n) && !n.endsWith('-cert.pub')).sort().slice(0, MAX_KEYS);
    return (await Promise.all(names.map((n) => describe(n).catch(() => null)))).filter(Boolean);
  }

  const free = (name) => !existsSync(join(dir, name)) && !existsSync(join(dir, `${name}.pub`));
  function suggestion(type) {
    const base = `id_${type}`;
    if (free(base)) return base;
    for (let n = 2; n < 100; n += 1) if (free(`${base}_${n}`)) return `${base}_${n}`;
    return base;
  }

  function validate(body) {
    if (!Object.hasOwn(TYPES, body.type)) throw new HttpError(400, 'Choose ed25519 or rsa');
    if (typeof body.name !== 'string' || !NAME.test(body.name)) throw new HttpError(400, 'The file name must look like id_ed25519_work: id_ then lowercase letters, digits or underscores');
    const comment = body.comment === undefined || body.comment === '' ? `${userInfo().username}@${hostname()}` : body.comment;
    if (typeof comment !== 'string' || comment.length > 100 || /[\x00-\x1f\x7f]/.test(comment) || comment.startsWith('-')) throw new HttpError(400, 'The comment must be plain text of at most 100 characters');
    const passphrase = body.passphrase ?? '';
    if (typeof passphrase !== 'string' || passphrase.length > 256 || /[\x00-\x1f\x7f]/.test(passphrase)) throw new HttpError(400, 'The passphrase must be plain text of at most 256 characters');
    if (passphrase !== '' && passphrase.length < 5) throw new HttpError(400, 'A passphrase needs at least 5 characters, or leave it empty for none');
    return { type: body.type, name: body.name, comment, passphrase };
  }

  return {
    'GET /api/ssh/keys': async () => {
      if (!canOpen) return { available: false, keys: [] };
      const [keys, agent] = await Promise.all([list(), agentState()]);
      return {
        available: true,
        agent: agent.available ? 'available' : 'unavailable',
        keychainSupported: platform === 'darwin',
        passphraseSupported: Boolean(askpass?.available),
        defaultComment: `${userInfo().username}@${hostname()}`,
        suggested: { ed25519: suggestion('ed25519'), rsa: suggestion('rsa') },
        keys: keys.map((key) => ({ ...key, inAgent: agent.fingerprints.has(key.fingerprint) })),
      };
    },

    'POST /api/ssh/keys': async ({ body }) => {
      requireLocal();
      const { type, name, comment, passphrase } = validate(body);
      if (passphrase !== '' && !askpass?.available) throw new HttpError(400, 'Passphrases are not supported on this system. Leave it empty, or run ssh-keygen in a terminal.');
      if (busy) throw new HttpError(409, 'A key is already being created');
      busy = true;
      const path = join(dir, name);
      let created = false;
      let grant = null;
      try {
        if (existsSync(dir) ? readdirSync(dir).filter((n) => n.endsWith('.pub')).length >= MAX_KEYS : false) throw new HttpError(409, `There are already ${MAX_KEYS} public keys in ${dir}`);
        if (!free(name)) throw new HttpError(409, `${name} already exists. Choose another name: Legit never replaces a key.`);
        mkdirSync(dir, { recursive: true, mode: 0o700 });

        const args = ['-q', ...TYPES[type], '-C', comment, '-f', path];
        let env = toolEnv({ agent: false });
        if (passphrase === '') {
          args.push('-N', '');
        } else {
          grant = await askpass.issue({ purpose: 'ssh-keygen', answer: passphrasePolicy(passphrase, path) });
          env = { ...env, ...grant.env, SSH_ASKPASS: grant.program, SSH_ASKPASS_REQUIRE: 'force' };
        }
        created = true;
        const result = await keygen(args, { env, timeout: KEYGEN_TIMEOUT_MS });
        if (result.code !== 0) throw new HttpError(500, 'ssh-keygen could not create the key');
        if (passphrase !== '' && (await keygen(['-y', '-P', '', '-f', path])).code === 0) {
          throw new HttpError(500, 'This ssh-keygen did not apply the passphrase, so no key was kept. Update OpenSSH (8.4 or newer) or leave the passphrase empty.');
        }
        const key = await describe(`${name}.pub`);
        if (!key) throw new HttpError(500, 'The key was created but could not be read back');
        log({ level: 'info', event: 'ssh_key_generated', name, type, passphrase: passphrase !== '' });
        return { key, passphrase: passphrase !== '' };
      } catch (error) {
        // Only files this call just created (the names were free a moment ago) are removed
        if (created) for (const file of [path, `${path}.pub`]) rmSync(file, { force: true });
        if (!(error instanceof HttpError)) log({ level: 'error', event: 'ssh_key_failed', name, message: String(error?.message ?? error).slice(0, 200) });
        throw error instanceof HttpError ? error : new HttpError(500, 'ssh-keygen could not create the key');
      } finally {
        grant?.revoke();
        busy = false;
      }
    },

    'POST /api/ssh/agent': async ({ body }) => {
      requireLocal();
      const passphrase = body.passphrase ?? '';
      if (typeof body.name !== 'string' || body.name === '') throw new HttpError(400, 'Choose one of the listed keys');
      if (typeof passphrase !== 'string' || passphrase.length > 256 || /[\x00-\x1f\x7f]/.test(passphrase)) throw new HttpError(400, 'The passphrase must be plain text of at most 256 characters');
      if (body.keychain !== undefined && typeof body.keychain !== 'boolean') throw new HttpError(400, 'keychain must be true or false');
      const keychain = body.keychain === true;
      if (keychain && platform !== 'darwin') throw new HttpError(400, 'The keychain option is only available on macOS');
      if (passphrase !== '' && !askpass?.available) throw new HttpError(400, 'Passphrases are not supported on this system. Run ssh-add in a terminal.');
      if (busy) throw new HttpError(409, 'A key is already being added');
      busy = true;
      let grant = null;
      try {
        // Only a key from the listing, never a path from the request
        const key = (await list()).find((k) => k.name === body.name);
        if (!key) throw new HttpError(404, 'That key was not found in ~/.ssh');
        if (!key.hasPrivate) throw new HttpError(409, `There is no private key file for ${key.name} on this computer`);
        if (!(await agentState()).available) {
          throw new HttpError(
            409,
            platform === 'win32'
              ? 'The OpenSSH Authentication Agent is not running. Start the "OpenSSH Authentication Agent" service, or run ssh-add in a terminal.'
              : 'No ssh-agent is running. Start one (ssh-agent) and open Legit from that session, or run ssh-add in a terminal.',
          );
        }
        const path = join(dir, key.name);
        let env = toolEnv();
        // Always through the broker when there is one: a wrong or missing passphrase then fails instead of waiting on a terminal
        if (askpass?.available) {
          grant = await askpass.issue({ purpose: 'ssh-add', answer: agentPolicy(passphrase, path) });
          env = { ...env, ...grant.env, SSH_ASKPASS: grant.program, SSH_ASKPASS_REQUIRE: 'force' };
        }
        const result = await runSsh('ssh-add', [...(keychain ? ['--apple-use-keychain'] : []), path], { env, timeout: 30_000 });
        const outcome = result.code === 0 ? 'added' : 'refused';
        log({ level: result.code === 0 ? 'info' : 'warn', event: 'ssh_agent_add', name: key.name, keychain, outcome });
        if (result.code !== 0) throw new HttpError(400, 'The key could not be added to ssh-agent. Check the passphrase.');
        return { name: key.name, inAgent: true };
      } finally {
        grant?.revoke();
        busy = false;
      }
    },

    // Opens the page of a host where the public key is added
    'POST /api/ssh/open-host': async ({ body }) => {
      requireLocal();
      if (!opener) throw new HttpError(403, 'Opening other programs is only available when Legit runs on this computer');
      let url;
      if (body.host === 'github') {
        url = HOST_PAGES.github;
      } else if (body.host === 'gitlab') {
        const account = body.account === undefined ? null : hosted?.list().find((a) => a.id === body.account && a.kind === 'gitlab');
        if (body.account !== undefined && !account) throw new HttpError(404, 'That account is not connected');
        url = gitlabPage(account ? account.host : 'gitlab.com');
      } else {
        throw new HttpError(400, 'Choose github or gitlab');
      }
      await opener('url', url);
      return { ok: true };
    },
  };
}
