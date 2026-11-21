import { existsSync, mkdtempSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createSettings } from '../server/settings.js';
import { makeRepo, sh, startServer } from './helpers.js';

let repo;
let server;
const json = async (res) => res.json();

beforeEach(async () => {
  repo = makeRepo();
  server = await startServer(repo);
});
afterEach(() => server.close());

describe('shared settings', () => {
  it('keeps the default commit template in the data folder, readable only by its owner', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'legit-settings-'));
    const withStore = await startServer(repo, { dataDir });
    try {
      expect(await json(await withStore.get('/api/settings'))).toEqual({ commitTemplate: '' });
      const saved = await withStore.post('/api/settings', { commitTemplate: 'feat(scope): \r\n\r\nWhy:' });
      expect(await json(saved)).toEqual({ commitTemplate: 'feat(scope): \n\nWhy:' });
      const file = join(dataDir, '.legit', 'settings.json');
      expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ commitTemplate: 'feat(scope): \n\nWhy:' });
      expect(statSync(file).mode & 0o077).toBe(0);
      expect(createSettings({ store: join(dataDir, '.legit') }).get().commitTemplate).toBe('feat(scope): \n\nWhy:');
    } finally {
      await withStore.close();
    }
  });

  it('refuses a template that is not text or is too long, and unknown keys do nothing', async () => {
    expect((await server.post('/api/settings', { commitTemplate: 5 })).status).toBe(400);
    expect((await server.post('/api/settings', { commitTemplate: 'x'.repeat(20_001) })).status).toBe(400);
    expect((await server.post('/api/settings', { commitTemplate: 'a\0b' })).status).toBe(400);
    expect(await json(await server.post('/api/settings', { other: 'x' }))).toEqual({ commitTemplate: '' });
  });
});

describe('commit template', () => {
  it('starts on the shared default and follows the chosen mode', async () => {
    await server.post('/api/settings', { commitTemplate: 'shared text' });
    expect((await json(await server.get('/api/repo-settings'))).commitTemplate).toEqual({ mode: 'default', custom: '', shared: 'shared text', effective: 'shared text' });

    expect((await server.post('/api/repo-settings/commit-template', { mode: 'custom', custom: 'only here' })).status).toBe(200);
    expect((await json(await server.get('/api/repo-settings'))).commitTemplate).toMatchObject({ mode: 'custom', custom: 'only here', effective: 'only here' });
    expect(sh(repo, 'config', '--local', 'legit.commitTemplateMode').trim()).toBe('custom');
    expect(existsSync(join(repo, '.git', 'legit', 'commit-template.txt'))).toBe(true);

    await server.post('/api/repo-settings/commit-template', { mode: 'none' });
    expect((await json(await server.get('/api/repo-settings'))).commitTemplate).toMatchObject({ mode: 'none', custom: 'only here', effective: '' });
    await server.post('/api/repo-settings/commit-template', { mode: 'default' });
    expect((await json(await server.get('/api/repo-settings'))).commitTemplate.effective).toBe('shared text');
  });

  it('is per repository and refuses bad input', async () => {
    const other = makeRepo({ name: 'other' });
    const otherServer = await startServer(other);
    try {
      await server.post('/api/repo-settings/commit-template', { mode: 'custom', custom: 'mine' });
      expect((await json(await otherServer.get('/api/repo-settings'))).commitTemplate).toMatchObject({ mode: 'default', custom: '' });
    } finally {
      await otherServer.close();
    }
    expect((await server.post('/api/repo-settings/commit-template', { mode: 'weird' })).status).toBe(400);
    expect((await server.post('/api/repo-settings/commit-template', {})).status).toBe(400);
    expect((await server.post('/api/repo-settings/commit-template', { mode: 'custom', custom: 'x'.repeat(20_001) })).status).toBe(400);
  });
});

describe('remotes', () => {
  it('lists, adds, edits and removes remotes', async () => {
    expect((await json(await server.get('/api/remote-config'))).remotes).toEqual([]);
    expect((await server.post('/api/remote-config/add', { name: 'origin', url: 'https://git.example.com/team/app.git' })).status).toBe(200);
    expect((await server.post('/api/remote-config/add', { name: 'backup', url: 'git@git.example.com:team/app.git' })).status).toBe(200);
    expect((await json(await server.get('/api/remote-config'))).remotes).toEqual([
      { name: 'backup', url: 'git@git.example.com:team/app.git', pushUrl: null, hasCredentials: false },
      { name: 'origin', url: 'https://git.example.com/team/app.git', pushUrl: null, hasCredentials: false },
    ]);

    expect((await server.post('/api/remote-config/url', { name: 'origin', url: 'https://git.example.com/other/app.git' })).status).toBe(200);
    expect(sh(repo, 'remote', 'get-url', 'origin').trim()).toBe('https://git.example.com/other/app.git');
    expect((await server.post('/api/remote-config/remove', { name: 'backup' })).status).toBe(400);
    expect((await server.post('/api/remote-config/remove', { name: 'backup', confirm: true })).status).toBe(200);
    expect(sh(repo, 'remote').trim()).toBe('origin');
  });

  it('refuses unsafe names and addresses, duplicates and unknown remotes', async () => {
    await server.post('/api/remote-config/add', { name: 'origin', url: 'https://git.example.com/team/app.git' });
    for (const name of ['', '-x', '--all', 'a b', 'a/b', '..', 'x'.repeat(65), 5]) {
      expect((await server.post('/api/remote-config/add', { name, url: 'https://git.example.com/a.git' })).status).toBe(400);
    }
    for (const url of ['', '-oProxyCommand=x', 'https://user:token@git.example.com/a.git', 'file:///srv/a.git', '/srv/a.git', 'ext::sh -c id', 'ftp://example.com/a.git', 'https://exa mple.com/a.git', 5]) {
      expect((await server.post('/api/remote-config/add', { name: 'new', url })).status).toBe(400);
      expect((await server.post('/api/remote-config/url', { name: 'origin', url })).status).toBe(400);
    }
    expect((await server.post('/api/remote-config/add', { name: 'origin', url: 'https://git.example.com/b.git' })).status).toBe(409);
    expect((await server.post('/api/remote-config/url', { name: 'ghost', url: 'https://git.example.com/b.git' })).status).toBe(404);
    expect((await server.post('/api/remote-config/remove', { name: 'ghost', confirm: true })).status).toBe(404);
    expect(sh(repo, 'remote').trim()).toBe('origin');
    expect(sh(repo, 'remote', 'get-url', 'origin').trim()).toBe('https://git.example.com/team/app.git');
  });

  it('masks credentials that are already in a configured address', async () => {
    sh(repo, 'remote', 'add', 'old', 'https://user:secret-token@git.example.com/team/app.git');
    const { remotes } = await json(await server.get('/api/remote-config'));
    expect(remotes[0]).toMatchObject({ name: 'old', hasCredentials: true, url: 'https://***@git.example.com/team/app.git' });
    expect(JSON.stringify(remotes)).not.toContain('secret-token');
  });

  it('shows a separate push address', async () => {
    sh(repo, 'remote', 'add', 'origin', 'https://git.example.com/team/app.git');
    sh(repo, 'remote', 'set-url', '--push', 'origin', 'git@git.example.com:team/app.git');
    expect((await json(await server.get('/api/remote-config'))).remotes[0]).toMatchObject({ url: 'https://git.example.com/team/app.git', pushUrl: 'git@git.example.com:team/app.git' });
  });
});
