import { existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { hangingServer, makeRepo, makeRoot, sh, startServer, waitFor, write } from './helpers.js';

let root;
let bare;
let alice;
let bob;
let server;
let hang;

const ident = ['-c', 'user.name=Test User', '-c', 'user.email=test@example.com'];
const commit = (dir, name, content, message) => {
  write(dir, name, content);
  sh(dir, 'add', '--', name);
  sh(dir, ...ident, 'commit', '-q', '-m', message);
};
const rev = (dir, ref) => sh(dir, 'rev-parse', ref).trim();

async function runJob(body) {
  const start = await server.post('/api/sync', body);
  if (start.status !== 200) return { httpStatus: start.status, ...(await start.json()) };
  return waitFor(async () => {
    const job = await (await server.get('/api/job')).json();
    return job.status !== 'running' && job;
  });
}

beforeEach(async () => {
  root = makeRoot();
  const seed = makeRepo({ root: makeRoot(), name: 'seed' });
  bare = join(makeRoot(), 'origin.git');
  sh(root, 'clone', '-q', '--bare', seed, bare);
  sh(root, 'clone', '-q', bare, 'alice');
  sh(root, 'clone', '-q', bare, 'bob');
  alice = join(root, 'alice');
  bob = join(root, 'bob');
  server = await startServer(alice, { cloneProtocols: ['https', 'ssh', 'file'] });
});
afterEach(async () => {
  await server.close();
  await hang?.close();
  hang = undefined;
});

describe('fetch and pull', () => {
  it('fetches new commits and fast-forwards with pull', async () => {
    commit(bob, 'b.txt', 'b\n', 'bob work');
    sh(bob, 'push', '-q', 'origin', 'main');

    expect(await runJob({ action: 'fetch' })).toMatchObject({ status: 'done', kind: 'fetch' });
    expect(rev(alice, 'origin/main')).toBe(rev(bob, 'HEAD'));
    expect(rev(alice, 'HEAD')).not.toBe(rev(bob, 'HEAD'));

    expect(await runJob({ action: 'pull' })).toMatchObject({ status: 'done', kind: 'pull', mode: 'ff-only' });
    expect(rev(alice, 'HEAD')).toBe(rev(bob, 'HEAD'));
  });

  it('refuses a diverged fast-forward pull, then pulls with rebase on request', async () => {
    commit(bob, 'b.txt', 'b\n', 'bob work');
    sh(bob, 'push', '-q', 'origin', 'main');
    commit(alice, 'c.txt', 'c\n', 'alice work');

    const refused = await runJob({ action: 'pull' });
    expect(refused.status).toBe('failed');
    expect(refused.error).toMatch(/fast-forward|diverg/i);

    expect(await runJob({ action: 'pull', mode: 'rebase' })).toMatchObject({ status: 'done' });
    expect(sh(alice, 'log', '--format=%s', '-3').trim().split('\n')).toEqual(['alice work', 'bob work', 'initial']);
  });

  it('explains a missing upstream, a detached HEAD and a bad mode', async () => {
    sh(alice, 'switch', '-q', '-c', 'local-only');
    expect(await runJob({ action: 'pull' })).toMatchObject({ httpStatus: 409 });
    sh(alice, 'switch', '-q', '--detach', 'HEAD');
    expect(await runJob({ action: 'pull' })).toMatchObject({ httpStatus: 409 });
    sh(alice, 'switch', '-q', 'main');
    expect(await runJob({ action: 'pull', mode: 'octopus' })).toMatchObject({ httpStatus: 400 });
    expect(await runJob({ action: 'teleport' })).toMatchObject({ httpStatus: 400 });
  });
});

describe('push', () => {
  it('pushes a new branch and sets its upstream', async () => {
    sh(alice, 'switch', '-q', '-c', 'feature/push');
    commit(alice, 'f.txt', 'f\n', 'feature');
    expect(await runJob({ action: 'push' })).toMatchObject({ status: 'done', kind: 'push', branch: 'feature/push' });
    expect(sh(bare, 'rev-parse', 'refs/heads/feature/push').trim()).toBe(rev(alice, 'HEAD'));
    expect(sh(alice, 'config', 'branch.feature/push.remote').trim()).toBe('origin');
  });

  it('reports a rejected push and allows force-with-lease only with the typed name, never on main', async () => {
    sh(alice, 'switch', '-q', '-c', 'shared');
    commit(alice, 's.txt', '1\n', 'shared one');
    expect((await runJob({ action: 'push' })).status).toBe('done');
    sh(bob, 'fetch', '-q', 'origin');
    sh(bob, 'switch', '-q', 'shared');
    commit(bob, 's.txt', 'bob\n', 'bob rewrite');
    sh(bob, 'push', '-q', 'origin', 'shared');
    sh(alice, ...ident, 'commit', '-q', '--amend', '-m', 'shared one, amended');

    const rejected = await runJob({ action: 'push' });
    expect(rejected.status).toBe('failed');
    expect(rejected.error).toMatch(/rejected|fetch first|non-fast-forward|Updates were rejected/i);

    expect(await runJob({ action: 'push', force: true })).toMatchObject({ httpStatus: 400 });
    expect(await runJob({ action: 'push', force: true, confirmName: 'other' })).toMatchObject({ httpStatus: 400 });

    sh(alice, 'fetch', '-q', 'origin');
    expect(await runJob({ action: 'push', force: true, confirmName: 'shared' })).toMatchObject({ status: 'done', force: true });
    expect(sh(bare, 'rev-parse', 'refs/heads/shared').trim()).toBe(rev(alice, 'HEAD'));

    sh(alice, 'switch', '-q', 'main');
    expect(await runJob({ action: 'push', force: true, confirmName: 'main' })).toMatchObject({ httpStatus: 403 });
  });

  it('pushes tags when asked', async () => {
    sh(alice, 'tag', 'v9');
    expect((await runJob({ action: 'push', tags: true })).status).toBe('done');
    expect(sh(bare, 'tag').trim()).toBe('v9');
  });
});

describe('push to a chosen remote', () => {
  let mirror;
  beforeEach(() => {
    mirror = join(makeRoot(), 'mirror.git');
    sh(root, 'init', '-q', '--bare', mirror);
    sh(alice, 'remote', 'add', 'mirror', mirror);
  });

  it('pushes the branch to the chosen remote and leaves origin and the upstream alone', async () => {
    const originMain = rev(bare, 'refs/heads/main');
    commit(alice, 'm.txt', 'm\n', 'for the mirror');
    const job = await runJob({ action: 'push', remote: 'mirror' });
    expect(job).toMatchObject({ status: 'done', kind: 'push', branch: 'main', remote: 'mirror' });
    expect(rev(mirror, 'refs/heads/main')).toBe(rev(alice, 'HEAD'));
    expect(rev(bare, 'refs/heads/main')).toBe(originMain);
    expect(sh(alice, 'config', 'branch.main.remote').trim()).toBe('origin');
  });

  it('sets the upstream to the chosen remote only when the branch has none yet', async () => {
    sh(alice, 'switch', '-q', '-c', 'feature/mirror');
    commit(alice, 'f.txt', 'f\n', 'feature');
    expect(await runJob({ action: 'push', remote: 'mirror' })).toMatchObject({ status: 'done', remote: 'mirror' });
    expect(sh(alice, 'config', 'branch.feature/mirror.remote').trim()).toBe('mirror');
    expect(rev(mirror, 'refs/heads/feature/mirror')).toBe(rev(alice, 'HEAD'));
  });

  it('treats the upstream remote named explicitly like a normal push', async () => {
    commit(alice, 'o.txt', 'o\n', 'to origin');
    expect(await runJob({ action: 'push', remote: 'origin' })).toMatchObject({ status: 'done', remote: 'origin' });
    expect(rev(bare, 'refs/heads/main')).toBe(rev(alice, 'HEAD'));
  });

  it('refuses a remote that is not configured, before running git', async () => {
    for (const remote of ['nope', '-o', '--upload-pack=x', '', 42, ['mirror']]) {
      expect(await runJob({ action: 'push', remote }), JSON.stringify(remote)).toMatchObject({ httpStatus: 400 });
    }
    expect(sh(mirror, 'for-each-ref').trim()).toBe('');
  });

  it('keeps the force-push rules for another remote', async () => {
    expect(await runJob({ action: 'push', remote: 'mirror', force: true, confirmName: 'main' })).toMatchObject({ httpStatus: 403 });
    sh(alice, 'switch', '-q', '-c', 'shared');
    commit(alice, 's.txt', '1\n', 'one');
    expect(await runJob({ action: 'push', remote: 'mirror', force: true })).toMatchObject({ httpStatus: 400 });
    expect(await runJob({ action: 'push', remote: 'mirror', force: true, confirmName: 'shared' })).toMatchObject({ status: 'done', force: true, remote: 'mirror' });
  });
});

describe('remote safety', () => {
  it('blocks the ext:: transport configured in a repository', async () => {
    const marker = join(tmpdir(), `lazygit-ui-ext-${Date.now()}`);
    sh(alice, 'remote', 'add', 'evil', `ext::sh -c touch% ${marker}`);
    const job = await runJob({ action: 'fetch' });
    expect(job.status).toBe('failed');
    expect(existsSync(marker)).toBe(false);
    rmSync(marker, { force: true });
  });

  it('applies the protocol allowlist to fetch, not only git defaults', async () => {
    await server.close();
    server = await startServer(alice);
    const job = await runJob({ action: 'fetch' });
    expect(job.status).toBe('failed');
    expect(job.error).toMatch(/transport 'file' not allowed|not allowed/i);
  });

  it('never shows credentials from a remote URL', async () => {
    sh(alice, 'remote', 'add', 'leaky', 'https://yoga:sekret-token@127.0.0.1:1/team/app.git');
    const job = await runJob({ action: 'fetch' });
    expect(job.status).toBe('failed');
    expect(JSON.stringify(job)).not.toContain('sekret');
  });

  it('runs one job at a time and cancels through /api/job/cancel', async () => {
    hang = await hangingServer();
    sh(alice, 'remote', 'set-url', 'origin', hang.url());
    expect((await server.post('/api/sync', { action: 'fetch' })).status).toBe(200);
    expect((await server.post('/api/sync', { action: 'fetch' })).status).toBe(409);
    expect((await server.post('/api/clone', { url: hang.url('x') })).status).toBe(409);
    expect((await server.post('/api/job/cancel', {})).status).toBe(200);
    const job = await waitFor(async () => {
      const j = await (await server.get('/api/job')).json();
      return j.status !== 'running' && j;
    });
    expect(job).toMatchObject({ status: 'cancelled', kind: 'fetch' });
  });

  it('tells each repository whether the running job is its own, and only lets the owner cancel it', async () => {
    hang = await hangingServer();
    sh(alice, 'remote', 'set-url', 'origin', hang.url());
    const started = await server.post('/api/sync', { action: 'fetch' });
    expect(await started.json()).toMatchObject({ status: 'running', kind: 'fetch', here: true });

    const mine = await (await server.get('/api/sync/job?repo=alice')).json();
    const theirs = await (await server.get('/api/sync/job?repo=bob')).json();
    expect(mine).toMatchObject({ status: 'running', kind: 'fetch', here: true });
    expect(theirs).toMatchObject({ status: 'running', kind: 'fetch', here: false });
    for (const body of [mine, theirs, await (await server.get('/api/job')).json()]) {
      expect(JSON.stringify(body)).not.toContain(root);
      expect(body).not.toHaveProperty('scope');
    }

    expect((await server.post('/api/sync?repo=bob', { action: 'fetch' })).status).toBe(409);
    const refused = await server.post('/api/sync/cancel?repo=bob', {});
    expect(refused.status).toBe(409);
    expect((await refused.json()).error).toMatch(/another repository/);
    expect((await (await server.get('/api/sync/job?repo=alice')).json()).status).toBe('running');

    expect((await server.post('/api/sync/cancel?repo=alice', {})).status).toBe(200);
    const done = await waitFor(async () => {
      const j = await (await server.get('/api/sync/job?repo=alice')).json();
      return j.status !== 'running' && j;
    });
    expect(done).toMatchObject({ status: 'cancelled', here: true });
    expect((await (await server.get('/api/sync/job?repo=bob')).json()).here).toBe(false);
  });

  it('reports a clone as belonging to no repository', async () => {
    hang = await hangingServer();
    expect((await server.post('/api/clone', { url: hang.url('x') })).status).toBe(200);
    expect(await (await server.get('/api/sync/job?repo=alice')).json()).toMatchObject({ status: 'running', kind: 'clone', here: false });
    expect((await server.post('/api/sync/cancel?repo=alice', {})).status).toBe(409);
    expect((await server.post('/api/clone/cancel', {})).status).toBe(200);
  });
});
