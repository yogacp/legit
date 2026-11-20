import { describe, expect, it } from 'vitest';
import { branchOptions, localNameOf } from '../src/lib/branch-filter.js';

const local = [{ name: 'main', current: true }, { name: 'feature/Login' }, { name: 'fix/typo' }];
const remote = [
  { name: 'origin/main', remote: 'origin' },
  { name: 'origin/feature/login-v2', remote: 'origin' },
  { name: 'upstream/release', remote: 'upstream' },
];
const names = (list) => list.map((b) => b.name);

describe('branchOptions', () => {
  it('lists every local branch and only remote branches without a local twin', () => {
    const { local: l, remote: r } = branchOptions(local, remote);
    expect(names(l)).toEqual(['main', 'feature/Login', 'fix/typo']);
    expect(names(r)).toEqual(['origin/feature/login-v2', 'upstream/release']);
  });

  it('matches anywhere in the name, ignoring case and surrounding spaces', () => {
    const { local: l, remote: r } = branchOptions(local, remote, '  LOGIN ');
    expect(names(l)).toEqual(['feature/Login']);
    expect(names(r)).toEqual(['origin/feature/login-v2']);
  });

  it('can match on the remote name, and returns empty groups when nothing matches', () => {
    expect(names(branchOptions(local, remote, 'upstream').remote)).toEqual(['upstream/release']);
    expect(branchOptions(local, remote, 'nothing-like-this')).toEqual({ local: [], remote: [] });
  });

  it('derives the local name from a remote branch, keeping slashes after the remote', () => {
    expect(localNameOf({ name: 'origin/feature/a/b', remote: 'origin' })).toBe('feature/a/b');
  });
});
