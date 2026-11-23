import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { errorSummary } from '../server/jobs.js';
import { accountId, accountOrigin } from '../server/hosted.js';
import { TOKEN, WRONG, authorized, connect, gitHost, helperCalls, resetHelperLog, setupGitHttp, teardownGitHttp } from './helpers-githttp.js';
import { hangingServer, makeRepo, makeRoot, sh, startServer, waitFor, write } from './helpers.js';

const ident = ['-c', 'user.name=Test User', '-c', 'user.email=test@example.com'];
const head = (path) => sh(path, 'rev-parse', 'HEAD').trim();

// A repository whose .gitmodules points at the given addresses; the gitlinks are put in the index directly so nothing is cloned
function superproject(entries, { origin = null, name = 'super' } = {}) {
  const repo = makeRepo({ root: makeRoot(), name });
  if (origin) sh(repo, 'remote', 'add', 'origin', origin);
  write(repo, '.gitmodules', entries.map((e) => `[submodule "${e.path}"]\n\tpath = ${e.path}\n\turl = ${e.url}\n`).join(''));
  for (const e of entries) sh(repo, 'update-index', '--add', '--cacheinfo', `160000,${e.sha},${e.path}`);
  sh(repo, 'add', '.gitmodules');
  sh(repo, ...ident, 'commit', '-q', '-m', 'add submodules');
  return repo;
}

describe.skipIf(process.platform === 'win32')('submodules with a connected hosted account', () => {
  let server;
  let logs;
  let hosts;
  let roots;
  let hang;

  beforeAll(setupGitHttp);
  afterAll(teardownGitHttp);

  beforeEach(() => {
    hosts = [];
    roots = [];
    resetHelperLog();
  });

  afterEach(async () => {
    await server?.close();
    server = undefined;
    await hang?.close();
    hang = undefined;
    await Promise.all(hosts.map((made) => made.close()));
  });

  async function host(options) {
    const root = makeRoot();
    const made = await gitHost({ root }, options);
    made.root = root;
    hosts.push(made);
    return made;
  }

  // A bare copy of a repository on a host, served at /team/<name>.git
  function publish(onHost, name, source) {
    const dest = join(onHost.root, 'team', `${name}.git`);
    sh(onHost.root, 'clone', '-q', '--bare', source, dest);
    sh(dest, 'config', 'http.receivepack', 'true');
    return dest;
  }

  const plain = (name) => makeRepo({ root: makeRoot(), name });
  const url = (onHost, name) => `https://${onHost.authority}/team/${name}.git`;

  async function start(repo, options = {}) {
    logs = [];
    server = await startServer(repo, { hostedEnabled: true, log: (entry) => logs.push(entry), ...options });
    return server;
  }

  async function run(path, body) {
    const res = await server.post(path, body);
    if (res.status !== 200) return { httpStatus: res.status, ...(await res.json()) };
    return waitFor(async () => {
      const job = await (await server.get('/api/job')).json();
      return job.status !== 'running' && job;
    });
  }

  const leaks = (secret, job, repo) =>
    [JSON.stringify(job), JSON.stringify(logs), readFileSync(join(repo, '.git', 'config'), 'utf8'), existsSync(join(repo, '.gitmodules')) ? readFileSync(join(repo, '.gitmodules'), 'utf8') : ''].some((text) => text.includes(secret));

  it('keeps the default as it was: the helper is asked, nothing is sent, and the failure says how to use the account', async () => {
    const onA = await host();
    publish(onA, 'lib', plain('lib'));
    const repo = plain('app');
    await start(repo);
    connect(server, onA);

    const job = await run('/api/submodule/add', { url: url(onA, 'lib'), path: 'vendor/lib' });
    expect(job).toMatchObject({ status: 'failed', accountHost: onA.authority });
    expect(job.viaAccount).toBeUndefined();
    expect(job.error).toMatch(/use Retry with your account/);
    expect(authorized(onA)).toEqual([]);
    expect(helperCalls()).toContain('get');
  });

  it('adds a submodule with the account token and leaves the token nowhere', async () => {
    const onA = await host();
    publish(onA, 'lib', plain('lib'));
    const repo = plain('app');
    await start(repo);
    connect(server, onA);

    const job = await run('/api/submodule/add', { url: url(onA, 'lib'), path: 'vendor/lib', useAccount: true });
    expect(job).toMatchObject({ status: 'done', viaAccount: true });
    expect(existsSync(join(repo, 'vendor', 'lib', 'a.txt'))).toBe(true);
    expect(authorized(onA).length).toBeGreaterThan(0);
    expect(helperCalls()).toBe('');
    expect(leaks(TOKEN, job, repo)).toBe(false);
    expect(logs.find((entry) => entry.event === 'sync_account_used')).toMatchObject({ kind: 'submodule-add', hosts: [onA.authority] });
  });

  it('keeps the token out of the environment of the git process', async () => {
    hang = await hangingServer();
    const authority = `127.0.0.1:${new URL(hang.url()).port}`;
    const repo = plain('app');
    await start(repo);
    const origin = `https://${authority}`;
    server.hosted.accept(JSON.stringify({ op: 'account', id: accountId('gitlab', accountOrigin('gitlab', origin)), kind: 'gitlab', url: origin, token: TOKEN }));

    expect((await server.post('/api/submodule/add', { url: hang.url('lib'), path: 'vendor/lib', useAccount: true })).status).toBe(200);
    const environments = await waitFor(() => {
      try {
        const pids = execFileSync('pgrep', ['-f', 'submodule add'], { encoding: 'utf8' }).split('\n').filter(Boolean);
        const text = pids.map((pid) => execFileSync('ps', ['eww', '-p', pid], { encoding: 'utf8' })).join('\n');
        return text.includes('LEGIT_ASKPASS_NONCE=') && text;
      } catch {
        return false;
      }
    });
    expect(environments).toContain('GIT_ASKPASS=');
    expect(environments).not.toContain(TOKEN);
    expect(environments).not.toContain('SECRET');

    await server.post('/api/job/cancel', {});
    await waitFor(async () => (await (await server.get('/api/job')).json()).status !== 'running');
  });

  it('updates every submodule, also one inside a submodule on another host with an account, without asking the helper', async () => {
    const onA = await host();
    const onB = await host();
    const nested = plain('nested');
    publish(onB, 'nested', nested);
    const sub1 = superproject([{ path: 'deps/nested', url: url(onB, 'nested'), sha: head(nested) }], { name: 'sub1' });
    publish(onA, 'sub1', sub1);
    const sub2 = plain('sub2');
    publish(onA, 'sub2', sub2);
    const repo = superproject(
      [
        { path: 'one', url: url(onA, 'sub1'), sha: head(sub1) },
        { path: 'two', url: url(onA, 'sub2'), sha: head(sub2) },
      ],
      { origin: url(onA, 'super') },
    );
    await start(repo);
    connect(server, onA);
    connect(server, onB);

    const job = await run('/api/submodule/update', { useAccount: true });
    expect(job).toMatchObject({ status: 'done', viaAccount: true });
    expect(existsSync(join(repo, 'one', 'a.txt'))).toBe(true);
    expect(existsSync(join(repo, 'two', 'a.txt'))).toBe(true);
    expect(existsSync(join(repo, 'one', 'deps', 'nested', 'a.txt'))).toBe(true);
    expect(authorized(onB).length).toBeGreaterThan(0);
    expect(helperCalls()).toBe('');
    expect(leaks(TOKEN, job, repo)).toBe(false);
  });

  it('never gives the token to a host inside a submodule that no connected account belongs to', async () => {
    const onA = await host();
    const stranger = await host();
    const nested = plain('nested');
    publish(stranger, 'nested', nested);
    const sub1 = superproject([{ path: 'deps/nested', url: url(stranger, 'nested'), sha: head(nested) }], { name: 'sub1' });
    publish(onA, 'sub1', sub1);
    const repo = superproject([{ path: 'one', url: url(onA, 'sub1'), sha: head(sub1) }], { origin: url(onA, 'super') });
    await start(repo);
    connect(server, onA);

    const job = await run('/api/submodule/update', { useAccount: true });
    expect(job.status).toBe('failed');
    expect(existsSync(join(repo, 'one', 'a.txt'))).toBe(true);
    expect(existsSync(join(repo, 'one', 'deps', 'nested', 'a.txt'))).toBe(false);
    expect(authorized(stranger)).toEqual([]);
    expect(leaks(TOKEN, job, repo)).toBe(false);
  });

  it('signs in for a submodule whose address is relative to the remote of the repository', async () => {
    const onA = await host();
    const sub2 = plain('sub2');
    publish(onA, 'sub2', sub2);
    const repo = superproject([{ path: 'two', url: '../sub2.git', sha: head(sub2) }], { origin: url(onA, 'super') });
    await start(repo);
    connect(server, onA);

    const job = await run('/api/submodule/update', { useAccount: true });
    expect(job).toMatchObject({ status: 'done', viaAccount: true });
    expect(existsSync(join(repo, 'two', 'a.txt'))).toBe(true);
    expect(helperCalls()).toBe('');
  });

  it('fails with a wrong token, names the scope to check, and leaves the token nowhere', async () => {
    const onA = await host();
    publish(onA, 'lib', plain('lib'));
    const repo = plain('app');
    await start(repo);
    connect(server, onA, WRONG);

    const job = await run('/api/submodule/add', { url: url(onA, 'lib'), path: 'vendor/lib', useAccount: true });
    expect(job.status).toBe('failed');
    expect(job.error).toMatch(/read_repository/);
    expect(leaks(WRONG, job, repo)).toBe(false);
    expect(helperCalls()).toBe('');
  });

  it('refuses a useAccount that is not a boolean, or when no connected account matches', async () => {
    const onA = await host();
    const onB = await host();
    publish(onA, 'lib', plain('lib'));
    const sub = plain('sub');
    const repo = superproject([{ path: 'one', url: url(onA, 'lib'), sha: head(sub) }], { origin: url(onA, 'super') });
    await start(repo);
    connect(server, onB);

    for (const value of [1, 'true', null, [], {}]) {
      expect((await server.post('/api/submodule/add', { url: url(onA, 'lib'), path: 'vendor/x', useAccount: value })).status).toBe(400);
      expect((await server.post('/api/submodule/update', { useAccount: value })).status).toBe(400);
    }
    const add = await server.post('/api/submodule/add', { url: url(onA, 'lib'), path: 'vendor/x', useAccount: true });
    expect(add.status).toBe(409);
    expect((await add.json()).error).toMatch(/No connected account matches/);
    expect((await server.post('/api/submodule/update', { useAccount: true })).status).toBe(409);
  });

  it('looks only at the submodule it is asked to update', async () => {
    const onA = await host();
    const onZ = await host();
    const subA = plain('suba');
    publish(onA, 'suba', subA);
    const subZ = plain('subz');
    publish(onZ, 'subz', subZ);
    const repo = superproject(
      [
        { path: 'aaa', url: url(onZ, 'subz'), sha: head(subZ) },
        { path: 'one', url: url(onA, 'suba'), sha: head(subA) },
      ],
      { origin: url(onA, 'super') },
    );
    await start(repo);
    connect(server, onZ);

    // only 'one' lives on a host without an account; the update of everything also reaches 'aaa' on the one that has it
    expect((await server.post('/api/submodule/update', { path: 'one', useAccount: true })).status).toBe(409);
    const all = await run('/api/submodule/update', { useAccount: true });
    expect(all).toMatchObject({ status: 'failed', viaAccount: true });
    // git clones every submodule before it checks any out, so 'aaa' is in .git/modules while its folder stays empty
    expect(existsSync(join(repo, '.git', 'modules', 'aaa', 'HEAD'))).toBe(true);
    expect(authorized(onZ).length).toBeGreaterThan(0);
    expect(authorized(onA)).toEqual([]);
    expect(helperCalls()).toBe('');
  });
});

describe('the reason of a failed submodule clone', () => {
  it('stays in front of the wrapper line git adds', () => {
    const lines = ["Cloning into 'x'...", "fatal: could not read Username for 'https://h': terminal prompts disabled", "fatal: clone of 'https://h/a.git' into submodule path 'x' failed", "Failed to clone 'x'. Retry scheduled", "fatal: clone of 'https://h/a.git' into submodule path 'x' failed", "Failed to clone 'x' a second time, aborting"];
    // the real reason first (the account hint depends on it); the retry line git prints in between is noise
    expect(errorSummary(lines, 1)).toMatch(/^fatal: could not read Username for 'https:\/\/h': terminal prompts disabled .*fatal: clone of 'https:\/\/h\/a\.git' into submodule path 'x' failed$/);
    expect(errorSummary(["fatal: clone of 'https://h/a.git' into submodule path 'x' failed"], 1)).toBe("fatal: clone of 'https://h/a.git' into submodule path 'x' failed");
  });
});
