import { describe, expect, it } from 'vitest';
import { redact } from '../server/git.js';
import { errorSummary } from '../server/jobs.js';

describe('errorSummary', () => {
  it('keeps the file list that follows a line ending in a colon', () => {
    const lines = [
      'From http://127.0.0.1/shop',
      'error: Your local changes to the following files would be overwritten by merge:',
      'cart.js',
      'Please commit your changes or stash them before you merge.',
      'Aborting',
      'Merge with strategy ort failed.',
    ];
    expect(errorSummary(lines, 1)).toBe(
      'error: Your local changes to the following files would be overwritten by merge: cart.js Please commit your changes or stash them before you merge.',
    );
  });

  it('uses the last error line, or the last line, or the exit code', () => {
    expect(errorSummary(['remote: x', 'fatal: Not possible to fast-forward, aborting.'], 128)).toBe('fatal: Not possible to fast-forward, aborting.');
    expect(errorSummary(['something odd'], 1)).toBe('something odd');
    expect(errorSummary([], 2)).toBe('git exited with code 2');
  });

  it('keeps the reason ssh gives before the generic "Could not read from remote repository"', () => {
    const lines = ['Cloning into x...', 'Host key verification failed.', 'fatal: Could not read from remote repository.', 'Please make sure you have the correct access rights'];
    expect(errorSummary(lines, 128)).toBe('Host key verification failed. fatal: Could not read from remote repository.');
    expect(errorSummary(['u@h: Permission denied (publickey).', 'fatal: Could not read from remote repository.'], 128)).toBe(
      'u@h: Permission denied (publickey). fatal: Could not read from remote repository.',
    );
    expect(errorSummary(['Cloning into x...', 'fatal: Could not read from remote repository.'], 128)).toBe('fatal: Could not read from remote repository.');
    expect(errorSummary(['remote: Counting', 'fatal: Could not read from remote repository.'], 128)).toBe('fatal: Could not read from remote repository.');
    expect(errorSummary(['fatal: Could not read from remote repository.'], 128)).toBe('fatal: Could not read from remote repository.');
  });

  it('keeps the reason of a submodule clone that failed', () => {
    const lines = [
      "Cloning into '/w/app/lib'...",
      "fatal: could not read Username for 'https://git.example.com': terminal prompts disabled",
      "fatal: clone of 'https://git.example.com/team/lib.git' into submodule path '/w/app/lib' failed",
      "Failed to clone 'lib'. Retry scheduled",
      "Cloning into '/w/app/lib'...",
      "fatal: could not read Username for 'https://git.example.com': terminal prompts disabled",
      "fatal: clone of 'https://git.example.com/team/lib.git' into submodule path '/w/app/lib' failed",
      "Failed to clone 'lib' a second time, aborting",
    ];
    expect(errorSummary(lines, 1)).toMatch(/^fatal: could not read Username for 'https:\/\/git\.example\.com': terminal prompts disabled fatal: clone of /);
    expect(errorSummary(["Cloning into 'x'...", "fatal: clone of 'u' into submodule path 'p' failed"], 1)).toBe("fatal: clone of 'u' into submodule path 'p' failed");
  });
});
import { parseCommitMeta, parseHistory, parseNameStatus, parseRef, parseRemoteBranches, parseTags } from '../server/parse.js';
import { hunkPatch, publicHunks, splitHunks } from '../server/patch.js';

const TWO_HUNKS = [
  'diff --git a/f.txt b/f.txt',
  'index 111..222 100644',
  '--- a/f.txt',
  '+++ b/f.txt',
  '@@ -1,3 +1,3 @@',
  ' a',
  '-b',
  '+B',
  ' c',
  '@@ -10,2 +10,3 @@',
  ' j',
  ' k',
  '+l',
  '\\ No newline at end of file',
  '',
].join('\n');

describe('splitHunks', () => {
  it('splits a single-file diff into header and hunks with stable ids', () => {
    const { header, hunks } = splitHunks(TWO_HUNKS);
    expect(header.split('\n')[0]).toBe('diff --git a/f.txt b/f.txt');
    expect(hunks).toHaveLength(2);
    expect(hunks[0].line).toBe(4);
    expect(hunks[1].body).toContain('\\ No newline at end of file');
    expect(splitHunks(TWO_HUNKS).hunks[1].id).toBe(hunks[1].id);
    expect(hunks[0].id).not.toBe(hunks[1].id);
  });

  it('exposes only index, line and id to the client', () => {
    expect(Object.keys(publicHunks(TWO_HUNKS)[0]).sort()).toEqual(['id', 'index', 'line']);
  });

  it('has no hunks for the combined diff of a conflicted file', () => {
    const cc = 'diff --cc a.txt\nindex 1,2..3\n--- a/a.txt\n+++ b/a.txt\n@@@ -1,1 -1,1 +1,5 @@@\n++<<<<<<< HEAD\n + ours\n';
    expect(splitHunks(cc).hunks).toEqual([]);
  });

  it('has no hunks for binary, empty or multi-file diffs', () => {
    expect(splitHunks('').hunks).toEqual([]);
    expect(splitHunks('diff --git a/x b/x\nBinary files a/x and b/x differ\n').hunks).toEqual([]);
    expect(splitHunks(`${TWO_HUNKS}${TWO_HUNKS.replaceAll('f.txt', 'g.txt')}`).hunks).toEqual([]);
  });

  it('builds a patch only when the id still matches', () => {
    const { hunks } = splitHunks(TWO_HUNKS);
    const patch = hunkPatch(TWO_HUNKS, 1, hunks[1].id);
    expect(patch.startsWith('diff --git')).toBe(true);
    expect(patch).toContain('+l');
    expect(patch).not.toContain('+B');
    expect(hunkPatch(TWO_HUNKS, 1, hunks[0].id)).toBeNull();
    expect(hunkPatch(TWO_HUNKS, 5, hunks[0].id)).toBeNull();
  });
});

describe('redact', () => {
  it('hides credentials in URLs', () => {
    expect(redact("fatal: unable to access 'https://yoga:glpat-SECRET@git.example.com/a.git/'")).toBe(
      "fatal: unable to access 'https://***@git.example.com/a.git/'",
    );
    expect(redact('ssh://git@host/x and https://host/y')).toBe('ssh://***@host/x and https://host/y');
    expect(redact(undefined)).toBe('');
  });
});

describe('history parsers', () => {
  it('classifies decorations by full ref name', () => {
    expect(parseRef('HEAD -> refs/heads/feature/x')).toEqual([{ type: 'head' }, { type: 'branch', name: 'feature/x', current: true }]);
    expect(parseRef('HEAD')).toEqual([{ type: 'head' }]);
    expect(parseRef('tag: refs/tags/v1.0')).toEqual([{ type: 'tag', name: 'v1.0' }]);
    expect(parseRef('refs/remotes/origin/main')).toEqual([{ type: 'remote', name: 'origin/main' }]);
    expect(parseRef('refs/remotes/origin/HEAD')).toEqual([]);
    expect(parseRef('refs/stash')).toEqual([]);
  });

  it('parses history records with parents and refs', () => {
    const raw = 'h2\x1fh1 h0\x1fAda\x1fada@example.com\x1f1700000000\x1fHEAD -> refs/heads/main, tag: refs/tags/v1\x1fMerge x\x1e\nh1\x1f\x1fBob\x1fbob@example.com\x1f1600000000\x1f\x1froot\x1e';
    const [merge, root] = parseHistory(raw);
    expect(merge).toMatchObject({ hash: 'h2', parents: ['h1', 'h0'], time: 1700000000, subject: 'Merge x' });
    expect(merge.refs.map((r) => r.type)).toEqual(['head', 'branch', 'tag']);
    expect(root.parents).toEqual([]);
    expect(root.refs).toEqual([]);
  });

  it('peels annotated tags and skips symbolic remote refs', () => {
    expect(parseTags('v1\x00tagobj\x00commit1\x00release\x002 days ago\nv0\x00commit0\x00\x00first\x00a year ago\n')).toEqual([
      { name: 'v1', hash: 'commit1', annotated: true, subject: 'release', date: '2 days ago' },
      { name: 'v0', hash: 'commit0', annotated: false, subject: 'first', date: 'a year ago' },
    ]);
    expect(
      parseRemoteBranches('refs/remotes/origin/HEAD\x00a\x00refs/remotes/origin/main\x00now\nrefs/remotes/origin/main\x00a\x00\x00now\n'),
    ).toEqual([{ name: 'origin/main', remote: 'origin', hash: 'a', date: 'now' }]);
  });

  it('parses -z name-status including renames', () => {
    expect(parseNameStatus('M\x00a.txt\x00R100\x00old.txt\x00new.txt\x00A\x00dir/b.txt\x00')).toEqual([
      { status: 'M', orig: null, path: 'a.txt' },
      { status: 'R', orig: 'old.txt', path: 'new.txt' },
      { status: 'A', orig: null, path: 'dir/b.txt' },
    ]);
  });

  it('parses commit metadata and keeps the full message', () => {
    const meta = parseCommitMeta('h\x00p1 p2\x00Ada\x00ada@x\x002026-01-01T00:00:00Z\x00Bob\x00bob@x\x002026-01-02T00:00:00Z\x00Title\n\nBody line\n\n');
    expect(meta).toMatchObject({ hash: 'h', parents: ['p1', 'p2'], message: 'Title\n\nBody line' });
    expect(meta.committer.name).toBe('Bob');
  });
});
