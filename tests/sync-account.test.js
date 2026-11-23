import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import https from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { accountId, accountOrigin } from '../server/hosted.js';
import { hangingServer, makeRepo, makeRoot, sh, startServer, waitFor, write } from './helpers.js';

const TOKEN = 'glpat-RW-SECRET-TOKEN-1234567890';
const READ_ONLY = 'glpat-RO-SECRET-TOKEN-0987654321';
const WRONG = 'glpat-WRONG-SECRET-TOKEN-000111222';
const basic = (token) => `Basic ${Buffer.from(`oauth2:${token}`).toString('base64')}`;
const ident = ['-c', 'user.name=Test User', '-c', 'user.email=test@example.com'];

let dir;
let cert;
let key;
let backend;
let helperLog;
const saved = {};

// A git server over https that runs git http-backend behind Basic auth. A read-only token may fetch but not push.
async function gitHost(bare, { redirectTo = null, tokens = { [TOKEN]: 'rw', [READ_ONLY]: 'ro' } } = {}) {
  const seen = [];
  const server = https.createServer({ cert, key }, (req, res) => {
    seen.push({ url: req.url, authorization: req.headers.authorization ?? null });
    if (redirectTo) {
      res.writeHead(302, { location: `https://${redirectTo()}${req.url}` });
      return res.end();
    }
    const access = Object.entries(tokens).find(([token]) => req.headers.authorization === basic(token))?.[1];
    if (!access) {
      res.writeHead(401, { 'www-authenticate': 'Basic realm="git"' });
      return res.end('denied');
    }
    if (access === 'ro' && req.url.includes('git-receive-pack')) {
      res.writeHead(403);
      return res.end('read only');
    }
    const url = new URL(req.url, 'https://x');
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      const child = spawn(backend, [], {
        env: {
          PATH: process.env.PATH,
          GIT_PROJECT_ROOT: bare.root,
          GIT_HTTP_EXPORT_ALL: '1',
          GIT_CONFIG_GLOBAL: '/dev/null',
          GIT_CONFIG_SYSTEM: '/dev/null',
          REQUEST_METHOD: req.method,
          PATH_INFO: url.pathname,
          QUERY_STRING: url.search.slice(1),
          CONTENT_TYPE: req.headers['content-type'] ?? '',
          CONTENT_LENGTH: String(body.length),
          REMOTE_USER: 'oauth2',
          REMOTE_ADDR: '127.0.0.1',
          ...(req.headers['content-encoding'] ? { HTTP_CONTENT_ENCODING: req.headers['content-encoding'] } : {}),
          ...(req.headers['git-protocol'] ? { HTTP_GIT_PROTOCOL: req.headers['git-protocol'] } : {}),
        },
        stdio: ['pipe', 'pipe', 'ignore'],
      });
      const out = [];
      child.stdout.on('data', (chunk) => out.push(chunk));
      child.stdin.on('error', () => {});
      child.stdin.end(body);
      child.on('close', () => {
        const output = Buffer.concat(out);
        const end = output.indexOf('\r\n\r\n');
        const head = output.subarray(0, end).toString('utf8').split('\r\n');
        const headers = {};
        let status = 200;
        for (const line of head) {
          const [name, ...rest] = line.split(': ');
          if (name.toLowerCase() === 'status') status = Number.parseInt(rest.join(': '), 10);
          else headers[name] = rest.join(': ');
        }
        res.writeHead(status, headers);
        res.end(output.subarray(end + 4));
      });
    });
    return undefined;
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    port,
    authority: `127.0.0.1:${port}`,
    url: `https://127.0.0.1:${port}/team/app.git`,
    seen,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

function connect(server, host, token = TOKEN) {
  const url = `https://${host.authority}`;
  server.hosted.accept(JSON.stringify({ op: 'account', id: accountId('gitlab', accountOrigin('gitlab', url)), kind: 'gitlab', url, token }));
}

const authorized = (host) => host.seen.filter((request) => request.authorization !== null);
const rev = (path, ref) => sh(path, 'rev-parse', ref).trim();
const commit = (path, name, content, message) => {
  write(path, name, content);
  sh(path, 'add', '--', name);
  sh(path, ...ident, 'commit', '-q', '-m', message);
};

describe.skipIf(process.platform === 'win32')('fetch, pull and push with a connected hosted account', () => {
  let root;
  let bare;
  let alice;
  let bob;
  let server;
  let logs;
  let hosts;
  let hang;

  async function host(options) {
    const made = await gitHost(bare, options);
    hosts.push(made);
    return made;
  }

  async function start(options = {}) {
    logs = [];
    server = await startServer(alice, { hostedEnabled: true, log: (entry) => logs.push(entry), ...options });
    return server;
  }

  async function run(body) {
    const res = await server.post('/api/sync', body);
    if (res.status !== 200) return { httpStatus: res.status, ...(await res.json()) };
    return waitFor(async () => {
      const job = await (await server.get('/api/job')).json();
      return job.status !== 'running' && job;
    });
  }

  const helperCalls = () => readFileSync(helperLog, 'utf8').trim();
  const leaks = (secret, job) => [JSON.stringify(job), JSON.stringify(logs), readFileSync(join(alice, '.git', 'config'), 'utf8')].some((text) => text.includes(secret));

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'legit-sync-account-'));
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', join(dir, 'k.pem'), '-out', join(dir, 'c.pem'), '-days', '1', '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1'], { stdio: 'ignore' });
    cert = readFileSync(join(dir, 'c.pem'));
    key = readFileSync(join(dir, 'k.pem'));
    backend = join(execFileSync('git', ['--exec-path'], { encoding: 'utf8' }).trim(), 'git-http-backend');

    // A credential helper that only records that it was asked, so the real keychain is never touched
    helperLog = join(dir, 'helper.log');
    writeFileSync(helperLog, '');
    const helper = join(dir, 'helper.sh');
    writeFileSync(helper, `#!/bin/sh\necho "$1" >> '${helperLog}'\n`);
    chmodSync(helper, 0o700);
    const config = join(dir, 'gitconfig');
    writeFileSync(config, `[credential]\n\thelper = ${helper}\n`);
    for (const name of ['GIT_SSL_CAINFO', 'GIT_CONFIG_GLOBAL', 'GIT_CONFIG_SYSTEM']) saved[name] = process.env[name];
    process.env.GIT_SSL_CAINFO = join(dir, 'c.pem');
    process.env.GIT_CONFIG_GLOBAL = config;
    process.env.GIT_CONFIG_SYSTEM = '/dev/null';
  });

  afterAll(() => {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  beforeEach(() => {
    hosts = [];
    root = makeRoot();
    const seed = makeRepo({ root: makeRoot(), name: 'seed' });
    const bareRoot = makeRoot();
    const bareDir = join(bareRoot, 'team', 'app.git');
    sh(root, 'clone', '-q', '--bare', seed, bareDir);
    sh(bareDir, 'config', 'http.receivepack', 'true');
    bare = { root: bareRoot, dir: bareDir };
    sh(root, 'clone', '-q', bareDir, 'alice');
    sh(root, 'clone', '-q', bareDir, 'bob');
    alice = join(root, 'alice');
    bob = join(root, 'bob');
    writeFileSync(helperLog, '');
  });

  afterEach(async () => {
    await server?.close();
    server = undefined;
    await hang?.close();
    hang = undefined;
    await Promise.all(hosts.map((made) => made.close()));
  });

  it('keeps the default exactly as it was: the user\'s helper is asked, no token is sent, and the failure says how to use the account', async () => {
    const origin = await host();
    sh(alice, 'remote', 'set-url', 'origin', origin.url);
    await start();
    connect(server, origin);

    const job = await run({ action: 'fetch' });
    expect(job).toMatchObject({ status: 'failed', accountHost: origin.authority });
    expect(job.viaAccount).toBeUndefined();
    expect(job.error).toMatch(new RegExp(`Your ${origin.authority} account is connected: use Retry with your account`));
    expect(job.error).not.toMatch(/Connect your/);
    expect(authorized(origin)).toEqual([]);
    expect(helperCalls()).toContain('get');
  });

  it('suggests saving a login when no account matches, or when the server cannot hold accounts', async () => {
    const origin = await host();
    sh(alice, 'remote', 'set-url', 'origin', origin.url);
    await start();
    const other = await host();
    connect(server, other);
    const job = await run({ action: 'fetch' });
    expect(job.accountHost).toBeUndefined();
    expect(job.error).toMatch(/Connect your .* account in Remote, or save a login/);
    await server.close();

    await start({ hostedEnabled: false });
    const plain = await run({ action: 'fetch' });
    expect(plain.error).toMatch(/Save a login for/);
    expect(plain.error).not.toMatch(/Connect your/);
  });

  it('fetches, pulls and pushes with the account token and never touches the user\'s credential helper', async () => {
    const origin = await host();
    sh(alice, 'remote', 'set-url', 'origin', origin.url);
    await start();
    connect(server, origin);

    commit(bob, 'b.txt', 'b\n', 'bob work');
    sh(bob, 'push', '-q', 'origin', 'main');
    const fetched = await run({ action: 'fetch', useAccount: true });
    expect(fetched).toMatchObject({ status: 'done', kind: 'fetch', viaAccount: true, accountHost: origin.authority, error: null });
    expect(rev(alice, 'origin/main')).toBe(rev(bob, 'HEAD'));

    commit(bob, 'c.txt', 'c\n', 'bob more');
    sh(bob, 'push', '-q', 'origin', 'main');
    const pulled = await run({ action: 'pull', useAccount: true });
    expect(pulled).toMatchObject({ status: 'done', kind: 'pull', viaAccount: true });
    expect(rev(alice, 'HEAD')).toBe(rev(bob, 'HEAD'));

    commit(alice, 'a.txt', 'a\n', 'alice work');
    const pushed = await run({ action: 'push', useAccount: true });
    expect(pushed).toMatchObject({ status: 'done', kind: 'push', viaAccount: true });
    expect(rev(bare.dir, 'main')).toBe(rev(alice, 'HEAD'));

    expect(authorized(origin).every((request) => request.authorization === basic(TOKEN))).toBe(true);
    expect(authorized(origin).length).toBeGreaterThan(0);
    expect(helperCalls()).toBe('');
    expect(leaks(TOKEN, pushed)).toBe(false);
    expect(logs.filter((entry) => entry.event === 'sync_account_used').map((entry) => entry.kind)).toEqual(['fetch', 'pull', 'push']);
  });

  it('gives every job its own grant, so a second job with the account works after the first one ended', async () => {
    const origin = await host();
    sh(alice, 'remote', 'set-url', 'origin', origin.url);
    await start();
    connect(server, origin);
    expect(await run({ action: 'fetch', useAccount: true })).toMatchObject({ status: 'done', viaAccount: true });
    expect(await run({ action: 'fetch', useAccount: true })).toMatchObject({ status: 'done', viaAccount: true });
    expect(helperCalls()).toBe('');
  });

  it('fails cleanly with a wrong token, says which scope to check, and leaves the token nowhere', async () => {
    const origin = await host();
    sh(alice, 'remote', 'set-url', 'origin', origin.url);
    await start();
    connect(server, origin, WRONG);

    const fetched = await run({ action: 'fetch', useAccount: true });
    expect(fetched.status).toBe('failed');
    expect(fetched.error).toMatch(/read repositories \(GitLab: read_repository/);
    expect(leaks(WRONG, fetched)).toBe(false);

    commit(alice, 'a.txt', 'a\n', 'alice work');
    const pushed = await run({ action: 'push', useAccount: true });
    expect(pushed.status).toBe('failed');
    expect(pushed.error).toMatch(/write to repositories \(GitLab: write_repository/);
    expect(leaks(WRONG, pushed)).toBe(false);
    expect(helperCalls()).toBe('');
  });

  it('lets a read-only token fetch but refuses its push with the write scope hint', async () => {
    const origin = await host();
    sh(alice, 'remote', 'set-url', 'origin', origin.url);
    await start();
    connect(server, origin, READ_ONLY);

    commit(bob, 'b.txt', 'b\n', 'bob work');
    sh(bob, 'push', '-q', 'origin', 'main');
    expect(await run({ action: 'fetch', useAccount: true })).toMatchObject({ status: 'done' });

    commit(alice, 'a.txt', 'a\n', 'alice work');
    const before = rev(bare.dir, 'main');
    const pushed = await run({ action: 'push', useAccount: true });
    expect(pushed.status).toBe('failed');
    expect(pushed.error).toMatch(/write_repository/);
    expect(rev(bare.dir, 'main')).toBe(before);
    expect(leaks(READ_ONLY, pushed)).toBe(false);
  });

  it('refuses a useAccount that is not a boolean, has no matching account, or cannot be served here', async () => {
    const origin = await host();
    sh(alice, 'remote', 'set-url', 'origin', origin.url);
    await start();
    for (const value of [1, 'true', null, [], {}]) {
      expect((await server.post('/api/sync', { action: 'fetch', useAccount: value })).status, JSON.stringify(value)).toBe(400);
    }

    const none = await run({ action: 'fetch', useAccount: true });
    expect(none).toMatchObject({ httpStatus: 409 });
    expect(none.error).toMatch(/No connected account matches/);
    connect(server, await host());
    expect((await run({ action: 'fetch', useAccount: true })).httpStatus).toBe(409);
    await server.close();

    await start({ hostedEnabled: false });
    const off = await run({ action: 'fetch', useAccount: true });
    expect(off).toMatchObject({ httpStatus: 409 });
    expect(off.error).toMatch(/Connected accounts are not available here/);
    expect(authorized(origin)).toEqual([]);
  });

  it('never hands the token to another host a redirect leads to', async () => {
    const target = await host();
    const origin = await host({ redirectTo: () => target.authority });
    sh(alice, 'remote', 'set-url', 'origin', origin.url);
    await start();
    connect(server, origin);

    const job = await run({ action: 'fetch', useAccount: true });
    expect(job.status).toBe('failed');
    expect(authorized(target)).toEqual([]);
    expect(logs.some((entry) => entry.event === 'askpass_refused' && entry.reason === 'host')).toBe(true);
    expect(leaks(TOKEN, job)).toBe(false);
  });

  it('sends the token only to the remote whose host matches an account when fetching all remotes', async () => {
    const matching = await host();
    const stranger = await host({ tokens: {} });
    sh(alice, 'remote', 'set-url', 'origin', matching.url);
    sh(alice, 'remote', 'add', 'second', stranger.url);
    await start();
    connect(server, matching);

    const job = await run({ action: 'fetch', useAccount: true });
    expect(job.status).toBe('failed');
    expect(authorized(matching).length).toBeGreaterThan(0);
    expect(authorized(stranger)).toEqual([]);
    expect(leaks(TOKEN, job)).toBe(false);
  });

  it('signs in for every remote of a fetch, also when several of them are on the same host', async () => {
    const origin = await host();
    sh(alice, 'remote', 'set-url', 'origin', origin.url);
    for (const name of ['second', 'third', 'fourth']) sh(alice, 'remote', 'add', name, origin.url);
    await start();
    connect(server, origin);

    const job = await run({ action: 'fetch', useAccount: true });
    expect(job).toMatchObject({ status: 'done', viaAccount: true });
    expect(helperCalls()).toBe('');
    expect(leaks(TOKEN, job)).toBe(false);
  });

  it('uses the host of the push address when it differs from the fetch address', async () => {
    const fetchHost = await host();
    const pushHost = await host();
    sh(alice, 'remote', 'set-url', 'origin', fetchHost.url);
    sh(alice, 'remote', 'set-url', '--push', 'origin', pushHost.url);
    await start();
    connect(server, pushHost);

    commit(alice, 'a.txt', 'a\n', 'alice work');
    const job = await run({ action: 'push', useAccount: true });
    expect(job).toMatchObject({ status: 'done', viaAccount: true, accountHost: pushHost.authority });
    expect(rev(bare.dir, 'main')).toBe(rev(alice, 'HEAD'));
    expect(authorized(pushHost).length).toBeGreaterThan(0);
    expect(fetchHost.seen).toEqual([]);

    // the fetch address has no account, so the same flag is refused for a fetch
    expect(await run({ action: 'fetch', useAccount: true })).toMatchObject({ httpStatus: 409 });
  });

  it('never echoes a login that is part of a remote address', async () => {
    const origin = await host();
    sh(alice, 'remote', 'set-url', 'origin', `https://someone:LOGIN-SECRET@${origin.authority}/team/app.git`);
    await start();
    connect(server, origin);

    for (const useAccount of [undefined, true]) {
      const job = await run({ action: 'fetch', ...(useAccount ? { useAccount } : {}) });
      expect(job.status).toBe('failed');
      expect(JSON.stringify(job)).not.toContain('LOGIN-SECRET');
      expect(JSON.stringify(logs)).not.toContain('LOGIN-SECRET');
    }
  });

  it('keeps the token out of the environment of the git process', async () => {
    hang = await hangingServer();
    const authority = `127.0.0.1:${new URL(hang.url()).port}`;
    sh(alice, 'remote', 'set-url', 'origin', hang.url());
    await start();
    server.hosted.accept(JSON.stringify({ op: 'account', id: accountId('gitlab', accountOrigin('gitlab', `https://${authority}`)), kind: 'gitlab', url: `https://${authority}`, token: TOKEN }));

    expect((await server.post('/api/sync', { action: 'fetch', useAccount: true })).status).toBe(200);
    const environments = await waitFor(() => {
      try {
        const pids = execFileSync('pgrep', ['-f', 'fetch --all --prune --progress'], { encoding: 'utf8' }).split('\n').filter(Boolean);
        const text = pids.map((pid) => execFileSync('ps', ['eww', '-p', pid], { encoding: 'utf8' })).join('\n');
        return text.includes('LEGIT_ASKPASS_NONCE=') && text;
      } catch {
        return false;
      }
    });
    expect(environments).toContain('GIT_ASKPASS=');
    expect(environments).not.toContain(TOKEN);
    expect(environments).not.toContain('SECRET');

    await server.post('/api/sync/cancel', {});
    await waitFor(async () => (await (await server.get('/api/job')).json()).status !== 'running');
  });
});
