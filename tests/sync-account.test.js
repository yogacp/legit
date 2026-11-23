import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { accountId, accountOrigin } from '../server/hosted.js';
import { READ_ONLY, TOKEN, WRONG, authorized, basic, connect, gitHost, helperCalls, resetHelperLog, setupGitHttp, teardownGitHttp } from './helpers-githttp.js';
import { hangingServer, makeRepo, makeRoot, sh, startServer, waitFor, write } from './helpers.js';

const ident = ['-c', 'user.name=Test User', '-c', 'user.email=test@example.com'];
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

  const leaks = (secret, job) => [JSON.stringify(job), JSON.stringify(logs), readFileSync(join(alice, '.git', 'config'), 'utf8')].some((text) => text.includes(secret));

  beforeAll(setupGitHttp);

  afterAll(teardownGitHttp);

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
    resetHelperLog();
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
