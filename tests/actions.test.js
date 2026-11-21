import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { makeRepo, sh, startServer, write } from './helpers.js';

let repo;
let server;
const json = async (res) => res.json();
const head = (ref = 'HEAD') => sh(repo, 'rev-parse', ref).trim();
const subject = (ref = 'HEAD') => sh(repo, 'log', '-1', '--format=%s', ref).trim();
const read = (name) => readFileSync(join(repo, name), 'utf8');
const commitFile = (name, content, message) => {
  write(repo, name, content);
  sh(repo, 'add', '--', name);
  sh(repo, 'commit', '-q', '-m', message);
  return head();
};

function makeConflict() {
  sh(repo, 'switch', '-q', '-c', 'other');
  const theirs = commitFile('a.txt', 'theirs\n', 'other change');
  sh(repo, 'switch', '-q', 'main');
  commitFile('a.txt', 'ours\n', 'main change');
  return theirs;
}

beforeEach(async () => {
  repo = makeRepo();
  server = await startServer(repo);
});
afterEach(() => server.close());

describe('branch, tag and checkout from a commit', () => {
  it('creates a branch at a commit, with or without switching to it', async () => {
    const first = head();
    commitFile('b.txt', 'b\n', 'second');
    expect((await server.post('/api/commit/branch', { hash: first, name: 'from-first' })).status).toBe(200);
    expect(head('from-first')).toBe(first);
    expect(sh(repo, 'branch', '--show-current').trim()).toBe('main');

    expect((await server.post('/api/commit/branch', { hash: first, name: 'and-switch', checkout: true })).status).toBe(200);
    expect(sh(repo, 'branch', '--show-current').trim()).toBe('and-switch');
    expect((await server.post('/api/commit/branch', { hash: first, name: 'bad..name' })).status).toBe(400);
    expect((await server.post('/api/commit/branch', { hash: first, name: '-f' })).status).toBe(400);
  });

  it('creates lightweight and annotated tags', async () => {
    const hash = head();
    expect((await server.post('/api/commit/tag', { hash, name: 'v1' })).status).toBe(200);
    expect((await server.post('/api/commit/tag', { hash, name: 'v2', message: 'Release two' })).status).toBe(200);
    expect(sh(repo, 'cat-file', '-t', 'v1').trim()).toBe('commit');
    expect(sh(repo, 'cat-file', '-t', 'v2').trim()).toBe('tag');
    expect((await server.post('/api/commit/tag', { hash, name: 'v1' })).status).toBe(409);
    expect((await server.post('/api/commit/tag', { hash, name: 'has space' })).status).toBe(400);
  });

  it('checks out a commit as a detached HEAD', async () => {
    const first = head();
    commitFile('b.txt', 'b\n', 'second');
    expect((await server.post('/api/commit/checkout', { hash: first })).status).toBe(200);
    expect(head()).toBe(first);
    expect(sh(repo, 'branch', '--show-current').trim()).toBe('');
  });

  it('rejects unknown and malformed commits', async () => {
    expect((await server.post('/api/commit/checkout', { hash: 'abcdef0123456' })).status).toBe(404);
    expect((await server.post('/api/commit/checkout', { hash: '--orphan' })).status).toBe(400);
    expect((await server.post('/api/commit/checkout', { hash: ['a'] })).status).toBe(400);
  });
});

describe('reset, revert and cherry-pick', () => {
  it('resets the current branch, requiring the typed name for a hard reset', async () => {
    const first = head();
    commitFile('b.txt', 'b\n', 'second');
    write(repo, 'a.txt', 'dirty\n');

    expect((await server.post('/api/commit/reset', { hash: first, mode: 'mixed' })).status).toBe(400);
    expect((await server.post('/api/commit/reset', { hash: first, mode: 'hard', confirm: true })).status).toBe(400);
    expect((await server.post('/api/commit/reset', { hash: first, mode: 'hard', confirm: true, confirmName: 'master' })).status).toBe(400);
    expect((await server.post('/api/commit/reset', { hash: first, mode: 'nuke', confirm: true })).status).toBe(400);
    expect(read('a.txt')).toBe('dirty\n');

    expect((await server.post('/api/commit/reset', { hash: first, mode: 'soft', confirm: true })).status).toBe(200);
    expect(head()).toBe(first);
    expect(sh(repo, 'diff', '--cached', '--name-only').trim()).toBe('b.txt');

    expect((await server.post('/api/commit/reset', { hash: first, mode: 'hard', confirm: true, confirmName: 'main' })).status).toBe(200);
    expect(read('a.txt')).toBe('one\n');
    expect(existsSync(join(repo, 'b.txt'))).toBe(false);
  });

  it('reverts a commit and a merge commit', async () => {
    const change = commitFile('a.txt', 'changed\n', 'change a');
    expect((await server.post('/api/commit/revert', { hash: change })).status).toBe(200);
    expect(read('a.txt')).toBe('one\n');
    expect(subject()).toBe('Revert "change a"');

    sh(repo, 'switch', '-q', '-c', 'side');
    commitFile('side.txt', 's\n', 'side work');
    sh(repo, 'switch', '-q', 'main');
    sh(repo, 'merge', '-q', '--no-ff', '-m', 'merge side', 'side');
    expect((await server.post('/api/commit/revert', { hash: head() })).status).toBe(200);
    expect(existsSync(join(repo, 'side.txt'))).toBe(false);
  });

  it('cherry-picks a commit from another branch', async () => {
    sh(repo, 'switch', '-q', '-c', 'other');
    const picked = commitFile('c.txt', 'c\n', 'add c');
    sh(repo, 'switch', '-q', 'main');
    expect((await server.post('/api/commit/cherry-pick', { hash: picked })).status).toBe(200);
    expect(subject()).toBe('add c');
    expect(read('c.txt')).toBe('c\n');
  });
});

describe('merge, rebase and conflicts', () => {
  it('merges by branch name for a readable message, and refuses a stale ref', async () => {
    sh(repo, 'switch', '-q', '-c', 'topic');
    const tip = commitFile('t.txt', 't\n', 'topic work');
    sh(repo, 'switch', '-q', 'main');
    commitFile('m.txt', 'm\n', 'main work');
    expect((await server.post('/api/commit/merge', { hash: tip, ref: 'main' })).status).toBe(409);
    expect((await server.post('/api/commit/merge', { hash: tip, ref: '--abort' })).status).toBe(400);
    expect((await server.post('/api/commit/merge', { hash: tip, ref: 'topic' })).status).toBe(200);
    expect(subject()).toBe("Merge branch 'topic'");
  });

  it('fast-forward merges a commit', async () => {
    sh(repo, 'switch', '-q', '-c', 'ahead');
    const tip = commitFile('d.txt', 'd\n', 'ahead');
    sh(repo, 'switch', '-q', 'main');
    expect((await server.post('/api/commit/merge', { hash: tip })).status).toBe(200);
    expect(head()).toBe(tip);
  });

  it('reports a merge conflict, resolves a file and continues', async () => {
    const theirs = makeConflict();
    const res = await server.post('/api/commit/merge', { hash: theirs });
    expect(res.status).toBe(409);
    const { error } = await res.json();
    expect(error).toMatch(/CONFLICT|Merge conflict|Automatic merge failed/);
    expect(error).not.toMatch(/^Command failed/);

    const status = await json(await server.get('/api/status'));
    expect(status.operations).toEqual(['merge']);
    expect(status.files.find((f) => f.path === 'a.txt').conflict).toBe(true);

    expect((await server.post('/api/operation', { action: 'continue' })).status).toBe(409);
    expect((await server.post('/api/resolve', { path: 'nope.txt', side: 'ours' })).status).toBe(409);
    expect((await server.post('/api/resolve', { path: 'a.txt', side: 'sideways' })).status).toBe(400);
    expect((await server.post('/api/resolve', { path: 'a.txt', side: 'theirs' })).status).toBe(200);
    expect(read('a.txt')).toBe('theirs\n');

    expect((await server.post('/api/operation', { action: 'skip' })).status).toBe(400);
    expect((await server.post('/api/operation', { action: 'continue' })).status).toBe(200);
    expect(sh(repo, 'rev-list', '--parents', '-n1', 'HEAD').trim().split(' ')).toHaveLength(3);
    expect(sh(repo, 'log', '-1', '--format=%B')).not.toContain('#');
    expect((await json(await server.get('/api/status'))).operations).toEqual([]);
  });

  it('rebases onto a commit and aborts a conflicting rebase only with confirmation', async () => {
    const theirs = makeConflict();
    const before = head();
    expect((await server.post('/api/commit/rebase', { hash: theirs })).status).toBe(409);
    expect((await json(await server.get('/api/status'))).operations).toEqual(['rebase']);

    expect((await server.post('/api/operation', { action: 'abort' })).status).toBe(400);
    expect((await server.post('/api/operation', { action: 'abort', confirm: true })).status).toBe(200);
    expect(head()).toBe(before);
    expect((await json(await server.get('/api/status'))).operations).toEqual([]);
    expect((await server.post('/api/operation', { action: 'abort', confirm: true })).status).toBe(409);
  });

  it('refuses to rebase a detached HEAD', async () => {
    sh(repo, 'switch', '-q', '--detach', 'HEAD');
    expect((await server.post('/api/commit/rebase', { hash: head() })).status).toBe(409);
  });
});

describe('hunks in the working copy', () => {
  async function twoHunkChange() {
    const lines = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`);
    commitFile('long.txt', `${lines.join('\n')}\n`, 'long file');
    lines[1] = 'line 2 changed';
    lines[17] = 'line 18 changed';
    write(repo, 'long.txt', `${lines.join('\n')}\n`);
    return json(await server.get('/api/diff?path=long.txt&area=unstaged'));
  }

  it('stages and unstages a single hunk', async () => {
    const diff = await twoHunkChange();
    expect(diff.hunks).toHaveLength(2);
    const [first] = diff.hunks;
    expect((await server.post('/api/hunk', { path: 'long.txt', area: 'unstaged', action: 'stage', index: 0, id: first.id })).status).toBe(200);
    const staged = sh(repo, 'diff', '--cached');
    expect(staged).toContain('+line 2 changed');
    expect(staged).not.toContain('+line 18 changed');

    const stagedDiff = await json(await server.get('/api/diff?path=long.txt&area=staged'));
    expect(stagedDiff.hunks).toHaveLength(1);
    const res = await server.post('/api/hunk', { path: 'long.txt', area: 'staged', action: 'unstage', index: 0, id: stagedDiff.hunks[0].id });
    expect(res.status).toBe(200);
    expect(sh(repo, 'diff', '--cached').trim()).toBe('');
  });

  it('discards one hunk only with confirmation and refuses stale ids', async () => {
    const diff = await twoHunkChange();
    const second = diff.hunks[1];
    const base = { path: 'long.txt', area: 'unstaged', index: 1, id: second.id };
    expect((await server.post('/api/hunk', { ...base, action: 'discard' })).status).toBe(400);
    expect((await server.post('/api/hunk', { ...base, action: 'discard', confirm: true })).status).toBe(200);
    expect(read('long.txt')).toContain('line 2 changed');
    expect(read('long.txt')).toContain('line 18\n');

    expect((await server.post('/api/hunk', { ...base, action: 'discard', confirm: true })).status).toBe(409);
    expect((await server.post('/api/hunk', { ...base, id: 'zz' , action: 'stage' })).status).toBe(400);
    expect((await server.post('/api/hunk', { ...base, action: 'unstage' })).status).toBe(400);
  });

  it('ignores diff.noprefix in the user config', async () => {
    sh(repo, 'config', 'diff.noprefix', 'true');
    const diff = await twoHunkChange();
    const res = await server.post('/api/hunk', { path: 'long.txt', area: 'unstaged', action: 'stage', index: 0, id: diff.hunks[0].id });
    expect(res.status).toBe(200);
  });
});

describe('reverse changes from a commit', () => {
  it('reverses one hunk or a whole file from a past commit into the working copy', async () => {
    const lines = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`);
    commitFile('long.txt', `${lines.join('\n')}\n`, 'long file');
    lines[1] = 'line 2 changed';
    lines[17] = 'line 18 changed';
    const hash = commitFile('long.txt', `${lines.join('\n')}\n`, 'two edits');

    const diff = await json(await server.get(`/api/commit/file?hash=${hash}&path=long.txt`));
    const res = await server.post('/api/commit/reverse', { hash, path: 'long.txt', index: 1, id: diff.hunks[1].id });
    expect(res.status).toBe(200);
    expect(read('long.txt')).toContain('line 2 changed');
    expect(read('long.txt')).toContain('line 18\n');
    expect(head()).toBe(hash);

    sh(repo, 'checkout', '--', 'long.txt');
    expect((await server.post('/api/commit/reverse', { hash, path: 'long.txt' })).status).toBe(200);
    expect(read('long.txt')).not.toContain('changed');
  });

  it('reports when the change no longer applies', async () => {
    const hash = commitFile('a.txt', 'two\n', 'edit a');
    write(repo, 'a.txt', 'completely different\n');
    expect((await server.post('/api/commit/reverse', { hash, path: 'a.txt' })).status).toBe(409);
    expect(read('a.txt')).toBe('completely different\n');
  });
});

describe('several commits at once', () => {
  const subjects = (range) => sh(repo, 'log', '--format=%s', range).trim().split('\n').filter(Boolean);
  const featureCommits = () => {
    sh(repo, 'switch', '-q', '-c', 'feature');
    const one = commitFile('one.txt', '1\n', 'one');
    const two = commitFile('two.txt', '2\n', 'two');
    const three = commitFile('three.txt', '3\n', 'three');
    sh(repo, 'switch', '-q', 'main');
    return { one, two, three };
  };

  it('cherry-picks oldest first, whatever order the client sends', async () => {
    const { one, two, three } = featureCommits();
    const res = await server.post('/api/commit/cherry-pick', { hashes: [three, one, two] });
    expect(res.status).toBe(200);
    expect(subjects('main~3..main')).toEqual(['three', 'two', 'one']);
  });

  it('cherry-picks commits that do not follow each other', async () => {
    const { one, three } = featureCommits();
    expect((await server.post('/api/commit/cherry-pick', { hashes: [three, one] })).status).toBe(200);
    expect(subjects('main~2..main')).toEqual(['three', 'one']);
    expect(existsSync(join(repo, 'two.txt'))).toBe(false);
  });

  it('reverses newest first', async () => {
    const a = commitFile('a.txt', 'a1\n', 'change a');
    const b = commitFile('a.txt', 'a2\n', 'change a again');
    expect((await server.post('/api/commit/revert', { hashes: [a, b] })).status).toBe(200);
    expect(subjects('HEAD~2..HEAD')).toEqual(['Revert "change a"', 'Revert "change a again"']);
    expect(read('a.txt')).toBe('one\n');
  });

  it('stops on a conflict with the sequencer running, so Continue, Skip and Abort apply', async () => {
    const theirs = makeConflict();
    const extra = (() => {
      sh(repo, 'switch', '-q', 'other');
      const h = commitFile('extra.txt', 'x\n', 'extra');
      sh(repo, 'switch', '-q', 'main');
      return h;
    })();
    expect((await server.post('/api/commit/cherry-pick', { hashes: [theirs, extra] })).status).toBe(409);
    const status = await json(await server.get('/api/status'));
    expect(status.operations).toContain('cherry-pick');
  });

  it('refuses merge commits, bad hashes and bad lists', async () => {
    sh(repo, 'switch', '-q', '-c', 'side');
    commitFile('side.txt', 's\n', 'side');
    sh(repo, 'switch', '-q', 'main');
    commitFile('main.txt', 'm\n', 'main');
    sh(repo, 'merge', '-q', '--no-edit', 'side');
    const merge = head();
    const plain = head('HEAD~1');
    const before = head();
    const refused = await server.post('/api/commit/cherry-pick', { hashes: [merge, plain] });
    expect(refused.status).toBe(409);
    expect((await refused.json()).error).toMatch(/one at a time/);
    expect((await server.post('/api/commit/revert', { hashes: [merge, plain] })).status).toBe(409);
    for (const hashes of [[], 'abc', [plain, '--all'], Array.from({ length: 201 }, () => plain)]) {
      expect((await server.post('/api/commit/cherry-pick', { hashes })).status, JSON.stringify(hashes).slice(0, 40)).toBe(400);
    }
    expect((await server.post('/api/commit/cherry-pick', { hashes: [plain, 'abcdef0123456'] })).status).toBe(404);
    expect(head()).toBe(before);
  });

  it('still takes a single hash', async () => {
    const { two } = featureCommits();
    expect((await server.post('/api/commit/cherry-pick', { hash: two })).status).toBe(200);
    expect(subject()).toBe('two');
  });

  it('downloads several commits as one patch series that git am applies', async () => {
    const { one, two, three } = featureCommits();
    const res = await server.get(`/api/commit/patch?hash=${three}&hash=${one}&hash=${two}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-disposition')).toBe('attachment; filename="3-commits.patch"');
    const text = await res.text();
    const order = ['Subject: [PATCH] one', 'Subject: [PATCH] two', 'Subject: [PATCH] three'].map((s) => text.indexOf(s));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect(order).toEqual([...order].sort((x, y) => x - y));
    write(repo, 'series.patch', text);
    sh(repo, '-c', 'user.name=t', '-c', 'user.email=t@e', 'am', '-q', 'series.patch');
    expect(subjects('main~3..main')).toEqual(['three', 'two', 'one']);
  });
});
