import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { READ_ONLY, TOKEN, WRONG, authorized, connect, gitHost, helperCalls, resetHelperLog, setupGitHttp, teardownGitHttp } from './helpers-githttp.js';
import { makeRepo, makeRoot, sh, startServer, waitFor, write } from './helpers.js';

const ident = ['-c', 'user.name=Test User', '-c', 'user.email=test@example.com'];
const subtreeMissing = (() => {
  try {
    const out = execFileSync('git', ['subtree'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    return !/usage: git subtree/.test(out);
  } catch (error) {
    return !/usage: git subtree/.test(`${error.stdout ?? ''}${error.stderr ?? ''}`);
  }
})();

const config = (repo, key) => {
  try {
    return sh(repo, 'config', '--local', '--get', key).trim();
  } catch {
    return '';
  }
};

describe.skipIf(process.platform === 'win32' || subtreeMissing)('subtrees with a connected hosted account', () => {
  let server;
  let logs;
  let onA;
  let bareLib;
  let repo;

  beforeAll(setupGitHttp);
  afterAll(teardownGitHttp);

  beforeEach(async () => {
    resetHelperLog();
    const root = makeRoot();
    onA = await gitHost({ root });
    onA.root = root;
    const lib = makeRepo({ root: makeRoot(), name: 'lib' });
    // its own history: an identical first commit in both repositories confuses git subtree split
    write(lib, 'lib-only.txt', 'library\n');
    sh(lib, 'add', '--', 'lib-only.txt');
    sh(lib, ...ident, 'commit', '-q', '-m', 'library file');
    bareLib = join(root, 'team', 'lib.git');
    sh(root, 'clone', '-q', '--bare', lib, bareLib);
    sh(bareLib, 'config', 'http.receivepack', 'true');
    repo = makeRepo({ root: makeRoot(), name: 'app' });
    logs = [];
    server = await startServer(repo, { hostedEnabled: true, log: (entry) => logs.push(entry) });
  });

  afterEach(async () => {
    await server?.close();
    await onA?.close();
  });

  const libUrl = () => `https://${onA.authority}/team/lib.git`;
  const body = (extra = {}) => ({ prefix: 'vendor/lib', url: libUrl(), ref: 'main', ...extra });

  async function run(path, payload) {
    const res = await server.post(path, payload);
    if (res.status !== 200) return { httpStatus: res.status, ...(await res.json()) };
    return waitFor(async () => {
      const job = await (await server.get('/api/job')).json();
      return job.status !== 'running' && job;
    });
  }

  const leaks = (secret, job) => [JSON.stringify(job), JSON.stringify(logs), readFileSync(join(repo, '.git', 'config'), 'utf8')].some((text) => text.includes(secret));

  // a commit made in the upstream repository through a throwaway clone, straight to the bare directory
  function upstreamCommit(name, message) {
    const work = join(makeRoot(), 'work');
    sh(makeRoot(), 'clone', '-q', bareLib, work);
    write(work, name, `${message}\n`);
    sh(work, 'add', '--', name);
    sh(work, ...ident, 'commit', '-q', '-m', message);
    sh(work, 'push', '-q', 'origin', 'HEAD:main');
  }

  it('keeps the default as it was: the helper is asked, nothing is sent, and nothing is remembered after a failure', async () => {
    connect(server, onA);
    const job = await run('/api/subtree/add', body());
    expect(job).toMatchObject({ status: 'failed', accountHost: onA.authority });
    expect(job.viaAccount).toBeUndefined();
    expect(job.error).toMatch(/use Retry with your account/);
    expect(authorized(onA)).toEqual([]);
    expect(helperCalls()).toContain('get');
    expect(existsSync(join(repo, 'vendor', 'lib'))).toBe(false);
    expect(config(repo, 'legitsubtree.vendor/lib.url')).toBe('');
  });

  it('adds, pulls and pushes with the account token, never asks the helper, and remembers the address only after a success', async () => {
    connect(server, onA);

    const add = await run('/api/subtree/add', body({ useAccount: true }));
    expect(add).toMatchObject({ status: 'done', viaAccount: true });
    expect(existsSync(join(repo, 'vendor', 'lib', 'a.txt'))).toBe(true);
    // the address and then the branch are written one after the other once the job is done
    await waitFor(() => config(repo, 'legitsubtree.vendor/lib.ref') !== '');
    expect(config(repo, 'legitsubtree.vendor/lib.url')).toBe(libUrl());
    expect(config(repo, 'legitsubtree.vendor/lib.ref')).toBe('main');

    upstreamCommit('upstream.txt', 'upstream change');
    const pull = await run('/api/subtree/pull', body({ useAccount: true }));
    expect(pull).toMatchObject({ status: 'done', viaAccount: true });
    expect(existsSync(join(repo, 'vendor', 'lib', 'upstream.txt'))).toBe(true);

    write(repo, 'vendor/lib/local.txt', 'local change\n');
    sh(repo, 'add', '--', 'vendor/lib/local.txt');
    sh(repo, ...ident, 'commit', '-q', '-m', 'local change in the subtree');
    const push = await run('/api/subtree/push', body({ useAccount: true }));
    expect(push).toMatchObject({ status: 'done', viaAccount: true });
    expect(sh(bareLib, 'log', '--format=%s', 'main')).toContain('local change in the subtree');

    expect(helperCalls()).toBe('');
    for (const job of [add, pull, push]) expect(leaks(TOKEN, job)).toBe(false);
    expect(logs.filter((entry) => entry.event === 'sync_account_used').map((entry) => entry.kind)).toEqual(['subtree-add', 'subtree-pull', 'subtree-push']);
  });

  it('lets a read-only token add and pull but refuses its push with the write scope hint', async () => {
    connect(server, onA, READ_ONLY);
    expect(await run('/api/subtree/add', body({ useAccount: true }))).toMatchObject({ status: 'done' });
    write(repo, 'vendor/lib/local.txt', 'local change\n');
    sh(repo, 'add', '--', 'vendor/lib/local.txt');
    sh(repo, ...ident, 'commit', '-q', '-m', 'local change in the subtree');
    const before = sh(bareLib, 'rev-parse', 'main');

    const push = await run('/api/subtree/push', body({ useAccount: true }));
    expect(push.status).toBe('failed');
    expect(push.error).toMatch(/write_repository/);
    expect(sh(bareLib, 'rev-parse', 'main')).toBe(before);
    expect(leaks(READ_ONLY, push)).toBe(false);
  });

  it('fails with a wrong token, says which scope to check, and writes nothing down', async () => {
    connect(server, onA, WRONG);
    const job = await run('/api/subtree/add', body({ useAccount: true }));
    expect(job.status).toBe('failed');
    expect(job.error).toMatch(/read_repository/);
    expect(leaks(WRONG, job)).toBe(false);
    expect(helperCalls()).toBe('');
    expect(config(repo, 'legitsubtree.vendor/lib.url')).toBe('');
  });

  it('refuses a useAccount that is not a boolean, or when no connected account matches', async () => {
    for (const value of [1, 'true', null, [], {}]) expect((await server.post('/api/subtree/add', body({ useAccount: value }))).status).toBe(400);
    const none = await server.post('/api/subtree/add', body({ useAccount: true }));
    expect(none.status).toBe(409);
    expect((await none.json()).error).toMatch(/No connected account matches/);

    connect(server, onA);
    expect(await run('/api/subtree/add', body({ useAccount: true }))).toMatchObject({ status: 'done' });
    for (const value of [1, 'true', null, [], {}]) {
      for (const path of ['/api/subtree/pull', '/api/subtree/push']) expect((await server.post(path, body({ useAccount: value }))).status).toBe(400);
    }
  });
});
