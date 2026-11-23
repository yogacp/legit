import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parseNumstat } from '../server/patch-apply.js';
import { makeRepo, makeRoot, sh, startServer, write } from './helpers.js';

const ident = ['-c', 'user.name=Test User', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false'];
let source;
let target;
let server;
const json = async (res) => res.json();

function commit(dir, message) {
  sh(dir, 'add', '-A');
  sh(dir, ...ident, 'commit', '-q', '-m', message);
}

beforeEach(async () => {
  const root = makeRoot();
  source = makeRepo({ root, name: 'source' });
  sh(root, 'clone', '-q', source, 'target');
  target = join(root, 'target');
  sh(target, 'config', 'user.name', 'Target');
  sh(target, 'config', 'user.email', 'target@example.com');
  sh(target, 'config', 'commit.gpgsign', 'false');
  server = await startServer(target);
});
afterEach(() => server.close());

const post = (path, body) => server.post(path, body);

describe('parseNumstat', () => {
  it('reads counts, binary files and renames', () => {
    const raw = ['2\t1\ta.txt', '-\t-\timg.png', '0\t0\t', 'old name.txt', 'new name.txt', ''].join('\0');
    expect(parseNumstat(raw)).toEqual([
      { path: 'a.txt', added: 2, deleted: 1 },
      { path: 'img.png', added: null, deleted: null },
      { path: 'new name.txt', added: 0, deleted: 0 },
    ]);
    expect(parseNumstat('')).toEqual([]);
  });
});

describe('checking a patch', () => {
  it('lists the files and says whether it applies', async () => {
    write(source, 'a.txt', 'one\ntwo\n');
    write(source, 'new.txt', 'hello\n');
    sh(source, 'add', '-A');
    const patch = sh(source, 'diff', '--cached', '--binary');
    const res = await json(await post('/api/patch/check', { patch }));
    expect(res).toMatchObject({ applies: true, mailbox: false, problem: '' });
    expect(res.files).toEqual([{ path: 'a.txt', added: 1, deleted: 0 }, { path: 'new.txt', added: 1, deleted: 0 }]);
    expect(sh(target, 'status', '--porcelain').trim()).toBe('');
  });

  it('says why a patch does not apply, and what is not a patch', async () => {
    write(source, 'a.txt', 'changed\n');
    const patch = sh(source, 'diff');
    write(target, 'a.txt', 'something else\n');
    const res = await json(await post('/api/patch/check', { patch }));
    expect(res).toMatchObject({ applies: false });
    expect(res.problem).toMatch(/a\.txt/);
    expect(await json(await post('/api/patch/check', { patch: 'just some words' }))).toMatchObject({ files: [], applies: false, problem: 'This is not a patch git can read' });
  });

  it('refuses empty, binary and oversized input', async () => {
    for (const patch of ['', '   ', 5, undefined, 'a\0b', 'x'.repeat(900 * 1024 + 1)]) expect((await post('/api/patch/check', { patch })).status).toBe(400);
  });
});

describe('applying a patch', () => {
  async function makePatch() {
    write(source, 'a.txt', 'one\ntwo\n');
    sh(source, 'add', '-A');
    return sh(source, 'diff', '--cached');
  }

  it('applies to the working copy, or to the working copy and the index, after confirmation', async () => {
    const patch = await makePatch();
    expect((await post('/api/patch/apply', { patch, mode: 'working' })).status).toBe(400);
    expect(await json(await post('/api/patch/apply', { patch, mode: 'working', confirm: true }))).toEqual({ ok: true, files: 1 });
    expect(readFileSync(join(target, 'a.txt'), 'utf8')).toBe('one\ntwo\n');
    expect(sh(target, 'status', '--porcelain').trim()).toBe('M a.txt');
    sh(target, 'checkout', '--', 'a.txt');
    expect((await post('/api/patch/apply', { patch, mode: 'index', confirm: true })).status).toBe(200);
    expect(sh(target, 'status', '--porcelain').trim()).toBe('M  a.txt');
  });

  it('leaves everything as it was when the patch does not apply', async () => {
    const patch = await makePatch();
    write(target, 'a.txt', 'different\n');
    const res = await post('/api/patch/apply', { patch, mode: 'working', confirm: true });
    expect(res.status).toBe(409);
    expect(readFileSync(join(target, 'a.txt'), 'utf8')).toBe('different\n');
    expect((await post('/api/patch/apply', { patch, mode: 'weird', confirm: true })).status).toBe(400);
  });

  it('applies a series made by format-patch as commits, oldest first, with their authors', async () => {
    write(source, 'one.txt', '1\n');
    commit(source, 'add one');
    write(source, 'two.txt', '2\n');
    commit(source, 'add two');
    const patch = sh(source, 'format-patch', '-2', '--stdout');
    const check = await json(await post('/api/patch/check', { patch }));
    expect(check).toMatchObject({ mailbox: true, commits: 2, applies: null });
    expect(await json(await post('/api/patch/apply', { patch, mode: 'commits', confirm: true }))).toEqual({ ok: true, commits: 2 });
    expect(sh(target, 'log', '--format=%s|%an', '-2').trim().split('\n')).toEqual(['add two|Test User', 'add one|Test User']);
    expect(existsSync(join(target, '.git', 'rebase-apply'))).toBe(false);
  });

  it('puts the repository back when a series stops half way, and refuses a plain diff as commits', async () => {
    write(source, 'one.txt', '1\n');
    commit(source, 'add one');
    write(source, 'one.txt', '1\n2\n');
    commit(source, 'extend one');
    const patch = sh(source, 'format-patch', '-2', '--stdout');
    write(target, 'one.txt', 'in the way\n');
    sh(target, 'add', '-A');
    sh(target, 'commit', '-q', '-m', 'target own one');
    const before = sh(target, 'rev-parse', 'HEAD');
    expect((await post('/api/patch/apply', { patch, mode: 'commits', confirm: true })).status).toBe(409);
    expect(sh(target, 'rev-parse', 'HEAD')).toBe(before);
    expect(existsSync(join(target, '.git', 'rebase-apply'))).toBe(false);
    expect(sh(target, 'status', '--porcelain').trim()).toBe('');

    write(source, 'plain.txt', 'p\n');
    sh(source, 'add', '-A');
    expect((await post('/api/patch/apply', { patch: sh(source, 'diff', '--cached'), mode: 'commits', confirm: true })).status).toBe(409);
  });

  it('never writes outside the repository or into .git', async () => {
    const escape = 'diff --git a/../outside.txt b/../outside.txt\nnew file mode 100644\n--- /dev/null\n+++ b/../outside.txt\n@@ -0,0 +1 @@\n+x\n';
    const hook = 'diff --git a/.git/hooks/post-commit b/.git/hooks/post-commit\nnew file mode 100755\n--- /dev/null\n+++ b/.git/hooks/post-commit\n@@ -0,0 +1 @@\n+touch /tmp/legit-pwned\n';
    for (const patch of [escape, hook]) {
      expect((await post('/api/patch/apply', { patch, mode: 'working', confirm: true })).status).toBe(409);
    }
    expect(existsSync(join(target, '..', 'outside.txt'))).toBe(false);
    expect(existsSync(join(target, '.git', 'hooks', 'post-commit'))).toBe(false);
  });
});
