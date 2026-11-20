import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { makeRepo, makeRoot, sh, startServer, write } from './helpers.js';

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
    for (const name of ['bad name', 'ends.lock', 'a..b', 'trailing/']) {
      const res = await server.post('/api/branch', { name });
      expect(res.status).toBe(400);
      expect((await json(res)).error).toBe(`"${name}" is not a valid branch name`);
    }
    const taken = await server.post('/api/branch', { name: 'feature/x' });
    expect(taken.status).toBe(409);
    expect((await json(taken)).error).toMatch(/already exists/);
    expect(sh(repo, 'branch', '--show-current').trim()).toBe('main');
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

  it('removes stashed untracked files from the working tree, and pop brings them back', async () => {
    write(repo, 'a.txt', 'edited\n');
    write(repo, 'dir/new.txt', 'untracked\n');
    expect((await server.post('/api/stash/push', { message: 'with untracked' })).status).toBe(200);
    expect(sh(repo, 'status', '--porcelain', '--untracked-files=all').trim()).toBe('');

    expect((await server.post('/api/stash/pop', { ref: 'stash@{0}' })).status).toBe(200);
    expect(sh(repo, 'status', '--porcelain', '--untracked-files=all').split('\n').filter(Boolean).sort()).toEqual([' M a.txt', '?? dir/new.txt']);
  });

  it('refuses to stash a clean tree', async () => {
    expect((await server.post('/api/stash/push', {})).status).toBe(409);
  });
});

describe('switching branches with uncommitted changes', () => {
  const current = () => sh(repo, 'branch', '--show-current').trim();
  const stashCount = () => sh(repo, 'stash', 'list').split('\n').filter(Boolean).length;
  const onFeature = () => {
    sh(repo, 'switch', '-q', '-c', 'feature');
    write(repo, 'a.txt', 'edited\n');
    write(repo, 'new.txt', 'untracked\n');
  };

  it('switches a clean tree without saving anything', async () => {
    sh(repo, 'branch', 'feature');
    const res = await server.post('/api/checkout', { branch: 'feature' });
    expect(res.status).toBe(200);
    expect(await json(res)).toEqual({ ok: true, note: null });
    expect(current()).toBe('feature');
  });

  it('refuses a dirty tree without a choice and changes nothing', async () => {
    onFeature();
    const res = await server.post('/api/checkout', { branch: 'main' });
    expect(res.status).toBe(409);
    expect(await json(res)).toMatchObject({ code: 'dirty', changed: 2 });
    expect(current()).toBe('feature');
    expect(sh(repo, 'status', '--porcelain')).toContain(' M a.txt');
    expect(stashCount()).toBe(0);
  });

  it('counts an untracked file as an uncommitted change', async () => {
    sh(repo, 'switch', '-q', '-c', 'feature');
    write(repo, 'only-new.txt', 'x\n');
    const res = await server.post('/api/checkout', { branch: 'main' });
    expect(res.status).toBe(409);
    expect((await json(res)).changed).toBe(1);
    expect(current()).toBe('feature');
  });

  it('stashes tracked and untracked changes, then switches', async () => {
    onFeature();
    const res = await server.post('/api/checkout', { branch: 'main', prepare: 'stash' });
    expect(res.status).toBe(200);
    expect((await json(res)).note).toContain('stash@{0}');
    expect(current()).toBe('main');
    expect(sh(repo, 'status', '--porcelain').trim()).toBe('');
    expect(sh(repo, 'stash', 'list', '--format=%s').trim()).toContain('Legit: before switching to main');
    expect(sh(repo, 'stash', 'show', '--include-untracked', '--name-only', 'stash@{0}')).toContain('new.txt');
  });

  it('commits every change on the old branch, then switches', async () => {
    onFeature();
    const res = await server.post('/api/checkout', { branch: 'main', prepare: 'commit', message: 'wip on feature' });
    expect(res.status).toBe(200);
    expect((await json(res)).note).toMatch(/committed as [0-9a-f]{7,}/);
    expect(current()).toBe('main');
    expect(sh(repo, 'log', '-1', '--format=%s', 'feature').trim()).toBe('wip on feature');
    expect(sh(repo, 'show', '--name-only', '--format=', 'feature').split('\n').filter(Boolean).sort()).toEqual(['a.txt', 'new.txt']);
    expect(sh(repo, 'log', '-1', '--format=%s', 'main').trim()).toBe('initial');
    expect(sh(repo, 'status', '--porcelain').trim()).toBe('');
  });

  it('refuses a commit without a message, and an unknown choice, before touching anything', async () => {
    onFeature();
    expect((await server.post('/api/checkout', { branch: 'main', prepare: 'commit', message: '  ' })).status).toBe(400);
    expect((await server.post('/api/checkout', { branch: 'main', prepare: 'discard' })).status).toBe(400);
    expect((await server.post('/api/checkout', { branch: 'main', prepare: ['stash'] })).status).toBe(400);
    expect(current()).toBe('feature');
    expect(sh(repo, 'log', '-1', '--format=%s').trim()).toBe('initial');
    expect(sh(repo, 'diff', '--cached', '--name-only').trim()).toBe('');
    expect(stashCount()).toBe(0);
  });

  it('refuses to switch while a merge is in progress', async () => {
    sh(repo, 'branch', 'feature');
    writeFileSync(join(repo, '.git', 'MERGE_HEAD'), `${sh(repo, 'rev-parse', 'HEAD').trim()}\n`);
    const res = await server.post('/api/checkout', { branch: 'feature', prepare: 'stash' });
    expect(res.status).toBe(409);
    expect((await json(res)).error).toMatch(/merge/);
    expect(current()).toBe('main');
  });

  it('applies the same rules to a remote branch and tracks it', async () => {
    const bareRoot = makeRoot();
    const bare = join(bareRoot, 'origin.git');
    sh(repo, 'branch', 'shared');
    sh(bareRoot, 'clone', '-q', '--bare', repo, bare);
    sh(repo, 'branch', '-D', 'shared');
    sh(repo, 'remote', 'add', 'origin', bare);
    sh(repo, 'fetch', '-q', 'origin');
    write(repo, 'a.txt', 'edited\n');

    expect((await server.post('/api/remote-branch/checkout', { name: 'origin/shared' })).status).toBe(409);
    expect(current()).toBe('main');

    const res = await server.post('/api/remote-branch/checkout', { name: 'origin/shared', prepare: 'stash' });
    expect(res.status).toBe(200);
    expect(current()).toBe('shared');
    expect(sh(repo, 'rev-parse', '--abbrev-ref', 'shared@{upstream}').trim()).toBe('origin/shared');
    expect(stashCount()).toBe(1);
  });
});

describe('committing selected files', () => {
  const committed = (ref = 'HEAD') => sh(repo, 'show', '--name-status', '--format=', ref).trim().split('\n').filter(Boolean).sort();
  const subject = () => sh(repo, 'log', '-1', '--format=%s').trim();

  it('commits only the selected file and leaves other staged changes staged', async () => {
    write(repo, 'a.txt', 'changed\n');
    write(repo, 'b.txt', 'b\n');
    sh(repo, 'add', 'b.txt');
    const res = await server.post('/api/commit', { message: 'only a', paths: ['a.txt'] });
    expect(res.status).toBe(200);
    expect(subject()).toBe('only a');
    expect(committed()).toEqual(['M\ta.txt']);
    expect(sh(repo, 'diff', '--cached', '--name-only').trim()).toBe('b.txt');
  });

  it('adds and commits a selected untracked file', async () => {
    write(repo, 'new/notes.md', 'hello\n');
    write(repo, 'other.txt', 'left alone\n');
    expect((await server.post('/api/commit', { message: 'add notes', paths: ['new/notes.md'] })).status).toBe(200);
    expect(committed()).toEqual(['A\tnew/notes.md']);
    expect(sh(repo, 'status', '--porcelain')).toContain('?? other.txt');
  });

  it('commits the whole current content of a partly staged file', async () => {
    write(repo, 'a.txt', 'one\ntwo\n');
    sh(repo, 'add', 'a.txt');
    write(repo, 'a.txt', 'one\ntwo\nthree\n');
    expect((await server.post('/api/commit', { message: 'all of a', paths: ['a.txt'] })).status).toBe(200);
    expect(sh(repo, 'show', 'HEAD:a.txt')).toBe('one\ntwo\nthree\n');
    expect(sh(repo, 'status', '--porcelain').trim()).toBe('');
  });

  it('commits a staged rename together with its old path', async () => {
    sh(repo, 'mv', 'a.txt', 'renamed.txt');
    write(repo, 'b.txt', 'b\n');
    sh(repo, 'add', 'b.txt');
    expect((await server.post('/api/commit', { message: 'rename', paths: ['renamed.txt'] })).status).toBe(200);
    expect(sh(repo, 'show', '--name-status', '-M', '--format=', 'HEAD').trim()).toMatch(/^R\d*\ta\.txt\trenamed\.txt$/);
    expect(sh(repo, 'diff', '--cached', '--name-only').trim()).toBe('b.txt');
  });

  it('refuses a missing message, bad paths, unchanged files and conflicts without committing', async () => {
    write(repo, 'a.txt', 'changed\n');
    const before = sh(repo, 'rev-parse', 'HEAD').trim();
    expect((await server.post('/api/commit', { message: '  ', paths: ['a.txt'] })).status).toBe(400);
    for (const paths of [[], ['../x'], ['/etc/passwd'], 'a.txt', [42]]) {
      expect((await server.post('/api/commit', { message: 'x', paths })).status, JSON.stringify(paths)).toBe(400);
    }
    const unchanged = await server.post('/api/commit', { message: 'x', paths: ['missing.txt'] });
    expect(unchanged.status).toBe(409);
    expect((await unchanged.json()).error).toMatch(/no changes/);
    expect(sh(repo, 'rev-parse', 'HEAD').trim()).toBe(before);
  });

  it('refuses a file with a merge conflict', async () => {
    sh(repo, 'switch', '-q', '-c', 'other');
    write(repo, 'a.txt', 'other side\n');
    sh(repo, '-c', 'user.name=t', '-c', 'user.email=t@e', 'commit', '-qam', 'other');
    sh(repo, 'switch', '-q', 'main');
    write(repo, 'a.txt', 'main side\n');
    sh(repo, '-c', 'user.name=t', '-c', 'user.email=t@e', 'commit', '-qam', 'main');
    try {
      sh(repo, 'merge', 'other');
    } catch {
      // the conflict is the point of this test
    }
    const res = await server.post('/api/commit', { message: 'x', paths: ['a.txt'] });
    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatch(/conflict/i);
  });
});
