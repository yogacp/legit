import { describe, expect, it } from 'vitest';
import { parseBranches, parseLog, parseStash, parseStatus } from '../server/parse.js';

describe('parseStatus', () => {
  it('reads branch header and every entry kind', () => {
    const raw = [
      '# branch.oid abc123',
      '# branch.head main',
      '# branch.upstream origin/main',
      '# branch.ab +2 -1',
      '1 M. N... 100644 100644 100644 aaa bbb staged.txt',
      '1 .M N... 100644 100644 100644 aaa bbb dir/with space.txt',
      '1 MM N... 100644 100644 100644 aaa bbb both.txt',
      '2 R. N... 100644 100644 100644 aaa bbb R100 new-name.txt',
      'old-name.txt',
      'u UU N... 100644 100644 100644 100644 aaa bbb ccc conflicted.txt',
      '? untracked.txt',
      '',
    ].join('\0');

    const status = parseStatus(raw);

    expect(status).toMatchObject({ branch: 'main', upstream: 'origin/main', ahead: 2, behind: 1 });
    expect(status.files).toEqual([
      { path: 'staged.txt', orig: null, index: 'M', worktree: '.', untracked: false, conflict: false },
      { path: 'dir/with space.txt', orig: null, index: '.', worktree: 'M', untracked: false, conflict: false },
      { path: 'both.txt', orig: null, index: 'M', worktree: 'M', untracked: false, conflict: false },
      { path: 'new-name.txt', orig: 'old-name.txt', index: 'R', worktree: '.', untracked: false, conflict: false },
      { path: 'conflicted.txt', orig: null, index: 'U', worktree: 'U', untracked: false, conflict: true },
      { path: 'untracked.txt', orig: null, index: '.', worktree: '.', untracked: true, conflict: false },
    ]);
  });

  it('returns an empty file list for a clean tree and tolerates a missing upstream', () => {
    const status = parseStatus('# branch.oid abc\0# branch.head main\0');
    expect(status.files).toEqual([]);
    expect(status).toMatchObject({ upstream: null, ahead: 0, behind: 0 });
  });
});

describe('parseLog', () => {
  it('splits records and refs', () => {
    const raw = 'h1\x1fh1s\x1fAda\x1f2 days ago\x1fHEAD -> main, tag: v1\x1ffirst\x1e\nh2\x1fh2s\x1fBob\x1f3 days ago\x1f\x1fsecond\x1e';
    const commits = parseLog(raw);
    expect(commits).toHaveLength(2);
    expect(commits[0]).toMatchObject({ hash: 'h1', author: 'Ada', refs: ['HEAD -> main', 'tag: v1'], subject: 'first' });
    expect(commits[1].refs).toEqual([]);
  });
});

describe('parseBranches and parseStash', () => {
  it('marks the current branch', () => {
    const raw =
      '*\x00main\x00abc1234\x00origin/main\x00[ahead 1]\x00subject\x002 days ago\n \x00dev\x00def5678\x00\x00\x00other\x001 day ago\n';
    const branches = parseBranches(raw);
    expect(branches[0]).toMatchObject({ name: 'main', current: true, upstream: 'origin/main', track: '[ahead 1]' });
    expect(branches[1]).toMatchObject({ name: 'dev', current: false, upstream: null });
  });

  it('reads stash entries', () => {
    expect(parseStash('stash@{0}\x1fWIP on main\x1f3 hours ago\n')).toEqual([
      { ref: 'stash@{0}', subject: 'WIP on main', date: '3 hours ago' },
    ]);
  });
});
