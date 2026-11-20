import { describe, expect, it } from 'vitest';
import { cloneUrlFromQuery, folderFromUrl, protocolOf, toHttps, toSsh } from '../src/lib/remote.js';

describe('remote URL helpers', () => {
  it('detects the protocol', () => {
    expect(protocolOf('https://git.example.com/team/app.git')).toBe('https');
    expect(protocolOf('http://git.example.com/team/app.git')).toBe('http');
    expect(protocolOf('git@git.example.com:team/app.git')).toBe('ssh');
    expect(protocolOf('ssh://git@git.example.com:2222/team/app.git')).toBe('ssh');
    expect(protocolOf('team/app')).toBeNull();
  });

  it('converts between https and ssh forms', () => {
    expect(toSsh('https://git.eigerindo.co.id/yogacp/legit.git')).toBe('git@git.eigerindo.co.id:yogacp/legit.git');
    expect(toSsh('https://github.com/team/app')).toBe('git@github.com:team/app.git');
    expect(toHttps('git@github.com:team/app.git')).toBe('https://github.com/team/app.git');
    expect(toHttps('ssh://git@git.example.com:2222/group/sub/app.git')).toBe('https://git.example.com/group/sub/app.git');
    expect(toSsh('https://user:pw@github.com/team/app.git')).toBeNull();
    expect(toHttps('not a url')).toBeNull();
  });

  it('derives a folder name', () => {
    expect(folderFromUrl('https://github.com/team/app.git')).toBe('app');
    expect(folderFromUrl('git@github.com:team/my-app.git')).toBe('my-app');
    expect(folderFromUrl('https://github.com/team/.git')).toBe('');
    expect(folderFromUrl('')).toBe('');
  });
});

describe('cloneUrlFromQuery', () => {
  const allowed = ['https', 'ssh'];

  it('accepts https and ssh URLs, trimmed', () => {
    expect(cloneUrlFromQuery('  https://git.example.com/team/app.git ', allowed)).toBe('https://git.example.com/team/app.git');
    expect(cloneUrlFromQuery('git@git.example.com:team/app.git', allowed)).toBe('git@git.example.com:team/app.git');
    expect(cloneUrlFromQuery('ssh://git@git.example.com:2222/team/app.git', allowed)).toBe('ssh://git@git.example.com:2222/team/app.git');
  });

  it('ignores plain search text and protocols that are not allowed', () => {
    for (const text of ['', 'shop', 'team/api', 'git.example.com/team/app', 'file:///tmp/x.git', 'ext::sh -c x']) {
      expect(cloneUrlFromQuery(text, allowed)).toBeNull();
    }
    expect(cloneUrlFromQuery('http://git.example.com/a.git', allowed)).toBeNull();
    expect(cloneUrlFromQuery('http://git.example.com/a.git', ['https', 'http'])).toBe('http://git.example.com/a.git');
    expect(cloneUrlFromQuery('git@git.example.com:team/app.git', ['https'])).toBeNull();
  });

  it('refuses credentials inside the URL and URLs with spaces', () => {
    expect(cloneUrlFromQuery('https://user:token@git.example.com/a.git', allowed)).toBeNull();
    expect(cloneUrlFromQuery('https://token@git.example.com/a.git', allowed)).toBeNull();
    expect(cloneUrlFromQuery('https://git.example.com/a b.git', allowed)).toBeNull();
  });
});
