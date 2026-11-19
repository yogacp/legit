import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { makeRepo, sh, startServer, write } from './helpers.js';

let repo;
let server;

beforeEach(async () => {
  repo = makeRepo();
  server = await startServer(repo);
});
afterEach(() => server.close());

const json = async (res) => res.json();

describe('status and diff', () => {
  it('reports staged, unstaged and untracked files with their diffs', async () => {
    write(repo, 'a.txt', 'one\ntwo\n');
    write(repo, 'staged.txt', 'new\n');
    sh(repo, 'add', 'staged.txt');
    write(repo, 'dir/untracked.txt', 'hello\n');

    const status = await json(await server.get('/api/status'));
    expect(status.branch).toBe('main');
    const byPath = Object.fromEntries(status.files.map((f) => [f.path, f]));
    expect(byPath['a.txt']).toMatchObject({ index: '.', worktree: 'M' });
    expect(byPath['staged.txt']).toMatchObject({ index: 'A', worktree: '.' });
    expect(byPath['dir/untracked.txt'].untracked).toBe(true);

    const unstaged = await json(await server.get('/api/diff?path=a.txt&area=unstaged'));
    expect(unstaged.text).toContain('+two');
    const staged = await json(await server.get('/api/diff?path=staged.txt&area=staged'));
    expect(staged.text).toContain('+new');
    const untracked = await json(await server.get('/api/diff?path=dir/untracked.txt&area=untracked'));
    expect(untracked.text).toContain('+hello');
  });

  it('rejects an unknown diff area and traversal paths', async () => {
    expect((await server.get('/api/diff?path=a.txt&area=weird')).status).toBe(400);
    expect((await server.get('/api/diff?path=../x&area=staged')).status).toBe(400);
  });

  it('treats a pathspec-looking name literally', async () => {
    write(repo, '*.txt', 'star\n');
    const res = await server.post('/api/stage', { paths: ['*.txt'] });
    expect(res.status).toBe(200);
    expect(sh(repo, 'diff', '--cached', '--name-only').trim()).toBe('*.txt');
  });
});

describe('staging, committing and discarding', () => {
  it('stages, unstages and commits', async () => {
    write(repo, 'b.txt', 'b\n');
    expect((await server.post('/api/stage', { paths: ['b.txt'] })).status).toBe(200);
    expect(sh(repo, 'diff', '--cached', '--name-only').trim()).toBe('b.txt');

    expect((await server.post('/api/unstage', { paths: ['b.txt'] })).status).toBe(200);
    expect(sh(repo, 'diff', '--cached', '--name-only').trim()).toBe('');

    await server.post('/api/stage', { paths: ['b.txt'] });
    expect((await server.post('/api/commit', { message: 'add b' })).status).toBe(200);
    expect(sh(repo, 'log', '-1', '--format=%s').trim()).toBe('add b');
  });

  it('rejects an empty message and a commit with nothing staged', async () => {
    expect((await server.post('/api/commit', { message: '   ' })).status).toBe(400);
    const res = await server.post('/api/commit', { message: 'nothing' });
    expect(res.status).toBe(409);
  });

  it('keeps a leading dash in the message instead of treating it as an option', async () => {
    write(repo, 'c.txt', 'c\n');
    await server.post('/api/stage', { paths: ['c.txt'] });
    await server.post('/api/commit', { message: '--amend not an option' });
    expect(sh(repo, 'log', '-1', '--format=%s').trim()).toBe('--amend not an option');
  });

  it('unstages in a repository with no commits yet', async () => {
    const fresh = makeRepo({ commit: false });
    const freshServer = await startServer(fresh);
    try {
      write(fresh, 'first.txt', 'x\n');
      await freshServer.post('/api/stage', { paths: ['first.txt'] });
      expect((await freshServer.post('/api/unstage', { paths: ['first.txt'] })).status).toBe(200);
      expect(sh(fresh, 'status', '--porcelain')).toContain('?? first.txt');
      expect(await json(await freshServer.get('/api/log'))).toEqual([]);
    } finally {
      await freshServer.close();
    }
  });

  it('discards only with explicit confirmation', async () => {
    write(repo, 'a.txt', 'changed\n');
    write(repo, 'junk.txt', 'junk\n');

    expect((await server.post('/api/discard', { paths: ['a.txt'] })).status).toBe(400);
    expect(sh(repo, 'status', '--porcelain')).toContain(' M a.txt');

    expect((await server.post('/api/discard', { paths: ['a.txt'], confirm: true })).status).toBe(200);
    expect((await server.post('/api/discard', { paths: ['junk.txt'], untracked: true, confirm: true })).status).toBe(200);
    expect(sh(repo, 'status', '--porcelain').trim()).toBe('');
  });
});

describe('branches, log and stash', () => {
  it('creates and switches branches and rejects bad names', async () => {
    expect((await server.post('/api/branch', { name: 'feature/x' })).status).toBe(200);
    let branches = await json(await server.get('/api/branches'));
    expect(branches.find((b) => b.current).name).toBe('feature/x');

    expect((await server.post('/api/checkout', { branch: 'main' })).status).toBe(200);
    branches = await json(await server.get('/api/branches'));
    expect(branches.find((b) => b.current).name).toBe('main');

    expect((await server.post('/api/branch', { name: '--detach' })).status).toBe(400);
    expect((await server.post('/api/branch', { name: 'bad name' })).status).toBe(409);
    expect((await server.post('/api/checkout', { branch: 'ghost' })).status).toBe(404);
    expect((await server.post('/api/checkout', { branch: '-f' })).status).toBe(400);
  });

  it('lists commits and shows one', async () => {
    const log = await json(await server.get('/api/log'));
    expect(log).toHaveLength(1);
    expect(log[0].subject).toBe('initial');

    const detail = await json(await server.get(`/api/commit?hash=${log[0].hash}`));
    expect(detail.text).toContain('initial');
    expect((await server.get('/api/commit?hash=--output=/tmp/x')).status).toBe(400);
  });

  it('pushes, shows, pops and drops stashes', async () => {
    write(repo, 'a.txt', 'dirty\n');
    expect((await server.post('/api/stash/push', { message: 'wip' })).status).toBe(200);
    let stashes = await json(await server.get('/api/stashes'));
    expect(stashes).toHaveLength(1);
    expect(stashes[0].subject).toContain('wip');

    const diff = await json(await server.get('/api/stash?ref=stash@{0}'));
    expect(diff.text).toContain('+dirty');

    expect((await server.post('/api/stash/pop', { ref: 'stash@{0}' })).status).toBe(200);
    expect(await json(await server.get('/api/stashes'))).toEqual([]);

    await server.post('/api/stash/push', {});
    expect((await server.post('/api/stash/drop', { ref: 'stash@{0}' })).status).toBe(400);
    expect((await server.post('/api/stash/drop', { ref: 'stash@{0}', confirm: true })).status).toBe(200);
    expect(await json(await server.get('/api/stashes'))).toEqual([]);
  });

  it('refuses to stash a clean tree', async () => {
    expect((await server.post('/api/stash/push', {})).status).toBe(409);
  });
});
