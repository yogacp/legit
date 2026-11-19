import { describe, expect, it } from 'vitest';
import { folderFromUrl, protocolOf, toHttps, toSsh } from '../src/lib/remote.js';

describe('remote URL helpers', () => {
  it('detects the protocol', () => {
    expect(protocolOf('https://git.example.com/team/app.git')).toBe('https');
    expect(protocolOf('http://git.example.com/team/app.git')).toBe('http');
    expect(protocolOf('git@git.example.com:team/app.git')).toBe('ssh');
    expect(protocolOf('ssh://git@git.example.com:2222/team/app.git')).toBe('ssh');
    expect(protocolOf('team/app')).toBeNull();
  });

  it('converts between https and ssh forms', () => {
    expect(toSsh('https://git.eigerindo.co.id/yogacp/lazygit-ui.git')).toBe('git@git.eigerindo.co.id:yogacp/lazygit-ui.git');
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
