import { describe, expect, it } from 'vitest';
import { repoWindowUrl } from '../src/lib/api.js';

describe('repoWindowUrl', () => {
  it('opens the repository on the same origin and carries the session token', () => {
    const url = new URL(repoWindowUrl('http://localhost:4317', 'shop', 'abc-123'));
    expect(url.origin).toBe('http://localhost:4317');
    expect(url.pathname).toBe('/');
    expect(url.searchParams.get('repo')).toBe('shop');
    expect(url.searchParams.get('t')).toBe('abc-123');
  });

  it('encodes nested and unusual repository names so they round-trip exactly', () => {
    for (const repo of ['team/app', 'my repo', 'a&b=c', 'ünï/cødé', '#hash?']) {
      expect(new URL(repoWindowUrl('http://localhost:4317', repo, 't')).searchParams.get('repo')).toBe(repo);
    }
  });

  it('ignores any path on the origin and leaves out a missing token', () => {
    const url = new URL(repoWindowUrl('http://localhost:4317/somewhere/else', 'shop', null));
    expect(url.pathname).toBe('/');
    expect(url.searchParams.has('t')).toBe(false);
  });
});
