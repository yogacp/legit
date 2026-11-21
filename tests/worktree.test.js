import { existsSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parseWorktrees } from '../server/parse.js';
import { makeRepo, makeRoot, sh, startServer, write } from './helpers.js';

let root;
let repo;
let server;

beforeEach(async () => {
  root = makeRoot();
  repo = makeRepo({ root, name: 'shop' });
  server = await startServer(repo);
});
afterEach(() => server.close());

const json = async (res) => res.json();
const list = async (query = '') => (await json(await server.get(`/api/worktrees${query}`))).worktrees;
const add = (body) => server.post('/api/worktree/add', body);
const inRepo = (path, name) => `${path}${path.includes('?') ? '&' : '?'}repo=${encodeURIComponent(name)}`;

describe('parseWorktrees', () => {
  it('reads the -z and the line-based porcelain output', () => {
    const fields = ['worktree /w/main', 'HEAD abc', 'branch refs/heads/main', '', 'worktree /w/old', 'HEAD def', 'detached', 'locked moving disks', 'prunable gitdir file points to non-existent location', ''];
    const expected = [
      { path: '/w/main', head: 'abc', branch: 'main', detached: false, bare: false, locked: null, prunable: null },
      { path: '/w/old', head: 'def', branch: null, detached: true, bare: false, locked: 'moving disks', prunable: 'gitdir file points to non-existent location' },
    ];
    expect(parseWorktrees(`${fields.join('\0')}\0`, '\0')).toEqual(expected);
    expect(parseWorktrees(`${fields.join('\n')}\n`, '\n')).toEqual(expected);
    expect(parseWorktrees('worktree /w\nlocked\n', '\n')[0].locked).toBe('');
  });
});

describe('listing and adding worktrees', () => {
  it('lists only the main worktree in a plain repository', async () => {
    const worktrees = await list();
    expect(worktrees).toHaveLength(1);
    expect(worktrees[0]).toMatchObject({ name: 'shop', main: true, current: true, branch: 'main', changes: null });
  });

  it('adds a worktree on a new branch, counts its changes and opens it by name', async () => {
    const res = await add({ branch: 'feat', create: true, folder: 'shop-feat' });
    expect(res.status).toBe(200);
    expect(await json(res)).toEqual({ ok: true, name: 'shop-feat' });

    write(join(root, 'shop-feat'), 'new.txt', 'x\n');
    const [main, linked] = await list('?status=1');
    expect(main).toMatchObject({ main: true, current: true, changes: 0 });
    expect(linked).toMatchObject({ name: 'shop-feat', branch: 'feat', main: false, current: false, changes: 1, missing: false });

    const status = await json(await server.get(inRepo('/api/status', 'shop-feat')));
    expect(status.branch).toBe('feat');
    const fromThere = await json(await server.get(inRepo('/api/worktrees', 'shop-feat')));
    expect(fromThere.worktrees.map((w) => w.current)).toEqual([false, true]);
  });

  it('adds a worktree for an existing branch, from a chosen commit, and in nested folders', async () => {
    sh(repo, 'branch', 'old');
    expect((await add({ branch: 'old', folder: 'trees/a/old' })).status).toBe(200);
    expect(sh(join(root, 'trees/a/old'), 'branch', '--show-current').trim()).toBe('old');

    const first = sh(repo, 'rev-parse', 'HEAD').trim();
    write(repo, 'b.txt', 'b\n');
    sh(repo, 'add', '.');
    sh(repo, '-c', 'user.name=T', '-c', 'user.email=t@e', 'commit', '-q', '-m', 'second');
    expect((await add({ branch: 'from-first', create: true, base: first.slice(0, 7), folder: 'ff' })).status).toBe(200);
    expect(sh(join(root, 'ff'), 'rev-parse', 'HEAD').trim()).toBe(first);
  });

  it('refuses bad branches, taken branches, existing folders and folders outside the workspace', async () => {
    sh(repo, 'branch', 'taken');
    mkdirSync(join(root, 'exists'));
    expect((await add({ branch: 'main', folder: 'w1' })).status).toBe(409);
    expect((await add({ branch: 'taken', create: true, folder: 'w2' })).status).toBe(409);
    expect((await add({ branch: 'nope', folder: 'w3' })).status).toBe(404);
    expect((await add({ branch: '-x', create: true, folder: 'w4' })).status).toBe(400);
    expect((await add({ branch: 'bad..name', create: true, folder: 'w5' })).status).toBe(400);
    expect((await add({ branch: 'ok', create: true, folder: 'exists' })).status).toBe(409);
    for (const folder of ['../escape', '/tmp/escape', '.', '']) {
      expect((await add({ branch: 'ok', create: true, folder })).status).toBe(400);
    }
    expect((await add({ branch: 'ok', create: true, base: 'fffffff', folder: 'w6' })).status).toBe(404);
    expect(await list()).toHaveLength(1);
  });
});

describe('removing, locking and pruning', () => {
  beforeEach(async () => {
    await add({ branch: 'feat', create: true, folder: 'shop-feat' });
  });
  const featPath = () => realpathSync(join(root, 'shop-feat'));

  it('removes a clean worktree after confirmation', async () => {
    expect((await server.post('/api/worktree/remove', { path: featPath() })).status).toBe(400);
    expect((await server.post('/api/worktree/remove', { path: featPath(), confirm: true })).status).toBe(200);
    expect(existsSync(join(root, 'shop-feat'))).toBe(false);
    expect(await list()).toHaveLength(1);
  });

  it('asks before deleting uncommitted changes and wants the folder name to force it', async () => {
    write(join(root, 'shop-feat'), 'wip.txt', 'wip\n');
    const path = featPath();
    const dirty = await server.post('/api/worktree/remove', { path, confirm: true });
    expect(dirty.status).toBe(409);
    expect(await json(dirty)).toMatchObject({ code: 'dirty', folder: 'shop-feat' });
    expect((await server.post('/api/worktree/remove', { path, confirm: true, force: true, confirmName: 'wrong' })).status).toBe(400);
    expect(existsSync(path)).toBe(true);
    expect((await server.post('/api/worktree/remove', { path, confirm: true, force: true, confirmName: 'shop-feat' })).status).toBe(200);
    expect(existsSync(path)).toBe(false);
  });

  it('never removes the main worktree or the one it is called from', async () => {
    const [main] = await list();
    expect((await server.post('/api/worktree/remove', { path: main.path, confirm: true })).status).toBe(409);
    const self = await server.post(inRepo('/api/worktree/remove', 'shop-feat'), { path: featPath(), confirm: true });
    expect(self.status).toBe(409);
    expect(existsSync(featPath())).toBe(true);
    expect((await server.post('/api/worktree/remove', { path: '/not/a/worktree', confirm: true })).status).toBe(404);
  });

  it('locks with a reason, refuses to remove a locked worktree, and unlocks', async () => {
    const path = featPath();
    expect((await server.post('/api/worktree/lock', { path, reason: 'on a\nUSB disk' })).status).toBe(200);
    expect((await list())[1].locked).toBe('on a USB disk');
    expect((await server.post('/api/worktree/remove', { path, confirm: true })).status).toBe(409);
    expect((await server.post('/api/worktree/unlock', { path })).status).toBe(200);
    expect((await list())[1].locked).toBe(null);
    expect((await server.post('/api/worktree/lock', { path: (await list())[0].path })).status).toBe(409);
  });

  it('prunes a worktree whose folder was deleted, after confirmation', async () => {
    rmSync(join(root, 'shop-feat'), { recursive: true, force: true });
    const [, gone] = await list();
    expect(gone).toMatchObject({ missing: true, name: 'shop-feat' });
    expect(gone.prunable).toBeTruthy();
    expect((await server.post('/api/worktree/prune', {})).status).toBe(400);
    expect((await server.post('/api/worktree/prune', { confirm: true })).status).toBe(200);
    expect(await list()).toHaveLength(1);
  });

  it('names the worktree that holds a branch when switching to it fails', async () => {
    const res = await server.post('/api/checkout', { branch: 'feat' });
    expect(res.status).toBe(409);
    expect(await json(res)).toMatchObject({ code: 'worktree', worktree: 'shop-feat' });
  });
});

describe('worktrees outside the workspace', () => {
  let outside;
  beforeEach(() => {
    outside = join(makeRoot(), 'ext');
    sh(repo, 'worktree', 'add', '-q', '-b', 'ext', outside);
    outside = realpathSync(outside);
  });

  it('lists and opens them by absolute path', async () => {
    const [, ext] = await list();
    expect(ext.name).toBe(outside);
    const status = await server.get(inRepo('/api/status', outside));
    expect(status.status).toBe(200);
    expect((await json(status)).branch).toBe('ext');
  });

  it('refuses folders the repository does not list, even with a .git file that points at it', async () => {
    const forged = join(makeRoot(), 'forged');
    mkdirSync(forged);
    const id = sh(repo, 'rev-parse', '--git-path', 'worktrees/ext').trim();
    writeFileSync(join(forged, '.git'), `gitdir: ${join(repo, id)}\n`);
    expect((await server.get(inRepo('/api/status', forged))).status).toBe(400);

    const stranger = makeRepo();
    expect((await server.get(inRepo('/api/status', stranger))).status).toBe(400);
    expect((await server.get(inRepo('/api/status', '/no/such/folder'))).status).toBe(404);
  });

  it('stops opening one once it is removed, even after it was opened', async () => {
    expect((await server.get(inRepo('/api/status', outside))).status).toBe(200);
    sh(repo, 'worktree', 'remove', outside);
    expect((await server.get(inRepo('/api/status', outside))).status).toBe(404);
  });
});
