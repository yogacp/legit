import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { hangingServer, makeRepo, makeRoot, startServer } from './helpers.js';

let home;
let envFile;
let server;
const json = async (res) => res.json();

beforeEach(() => {
  home = makeRoot();
  mkdirSync(join(home, 'Documents', 'work'), { recursive: true });
  mkdirSync(join(home, 'Projects'));
  mkdirSync(join(home, '.hidden'));
  writeFileSync(join(home, 'notes.txt'), 'a file, never listed');
  makeRepo({ root: join(home, 'Projects'), name: 'shop' });
  envFile = join(makeRoot(), '.env');
  writeFileSync(envFile, 'PORT=4317\n');
});
afterEach(() => server?.close());

const start = (options = {}) => startServer(null, { unconfigured: true, repoName: null, home, envFile, ...options });

describe('without a workspace folder', () => {
  it('starts, says so in meta, and refuses repository and clone routes', async () => {
    server = await start();
    expect(await json(await server.get('/api/meta'))).toMatchObject({ root: null, rootPath: null, rootLocked: false });
    expect((await server.get('/api/repos')).status).toBe(409);
    expect((await server.get('/api/status?repo=shop')).status).toBe(409);
    expect((await server.post('/api/clone', { url: 'https://example.com/a.git' })).status).toBe(409);
    const doctor = await json(await server.get('/api/doctor'));
    expect(doctor.system.find((c) => c.id === 'workspace')).toMatchObject({ status: 'warn' });
  });
});

describe('browsing folders', () => {
  it('lists only visible folders of home, marking repositories', async () => {
    server = await start();
    const listing = await json(await server.get('/api/fs/dirs'));
    expect(listing).toMatchObject({ display: '~', parent: null, canChoose: false });
    expect(listing.entries.map((e) => e.name)).toEqual(['Documents', 'Projects']);

    const projects = await json(await server.get(`/api/fs/dirs?path=${encodeURIComponent(listing.entries[1].path)}`));
    expect(projects).toMatchObject({ display: join('~', 'Projects'), canChoose: true });
    expect(projects.entries).toEqual([expect.objectContaining({ name: 'shop', isRepo: true })]);
    expect(projects.parent).toBe(listing.path);
    expect(projects.crumbs).toEqual([
      { label: '~', path: listing.path },
      { label: 'Projects', path: join(listing.path, 'Projects') },
    ]);
  });

  it('refuses paths outside home, relative paths, files and missing folders', async () => {
    server = await start();
    const outside = makeRoot();
    expect((await server.get(`/api/fs/dirs?path=${encodeURIComponent(outside)}`)).status).toBe(400);
    expect((await server.get('/api/fs/dirs?path=%2F')).status).toBe(400);
    expect((await server.get(`/api/fs/dirs?path=${encodeURIComponent(join(home, '..'))}`)).status).toBe(400);
    expect((await server.get('/api/fs/dirs?path=Projects')).status).toBe(400);
    expect((await server.get(`/api/fs/dirs?path=${encodeURIComponent(join(home, 'notes.txt'))}`)).status).toBe(400);
    expect((await server.get(`/api/fs/dirs?path=${encodeURIComponent(join(home, 'missing'))}`)).status).toBe(404);
  });

  it('does not follow symlinks that leave home', async () => {
    const outside = makeRoot();
    symlinkSync(outside, join(home, 'escape'));
    symlinkSync(join(home, 'Projects'), join(home, 'shortcut'));
    server = await start();
    const names = (await json(await server.get('/api/fs/dirs'))).entries.map((e) => e.name);
    expect(names).toContain('shortcut');
    expect(names).not.toContain('escape');
    expect((await server.get(`/api/fs/dirs?path=${encodeURIComponent(join(home, 'escape'))}`)).status).toBe(400);
  });

  it('suggests common folders that exist', async () => {
    server = await start();
    const { suggestions } = await json(await server.get('/api/fs/suggestions'));
    expect(suggestions.map((s) => s.display)).toEqual([join('~', 'Projects'), join('~', 'Documents')]);
  });
});

describe('creating folders', () => {
  it('creates a folder inside home and refuses bad names and places', async () => {
    server = await start();
    const res = await server.post('/api/fs/mkdir', { parent: home, name: 'Code Work' });
    expect(res.status).toBe(200);
    expect(existsSync(join(home, 'Code Work'))).toBe(true);
    expect((await server.post('/api/fs/mkdir', { parent: home, name: 'Code Work' })).status).toBe(409);
    for (const name of ['..', '.secret', '-x', 'a/b', 'a\\b', '', 'x'.repeat(101), 'trailing.']) {
      expect((await server.post('/api/fs/mkdir', { parent: home, name })).status).toBe(400);
    }
    expect((await server.post('/api/fs/mkdir', { parent: makeRoot(), name: 'nope' })).status).toBe(400);
  });
});

describe('choosing the workspace', () => {
  it('switches the workspace, saves it to .env and lists its repositories', async () => {
    server = await start();
    const projects = join(home, 'Projects');
    const res = await server.post('/api/workspace', { path: projects });
    expect(res.status).toBe(200);
    expect((await json(res)).root).toBe(join('~', 'Projects'));
    expect(readFileSync(envFile, 'utf8')).toBe(`PORT=4317\nLAZYGIT_UI_ROOT=${projects}\n`);
    expect((await json(await server.get('/api/meta'))).rootPath).toBe(projects);
    expect((await json(await server.get('/api/repos'))).repos).toEqual(['shop']);
    expect((await server.get('/api/status?repo=shop')).status).toBe(200);

    expect((await server.post('/api/workspace', { path: join(home, 'Documents') })).status).toBe(200);
    expect((await json(await server.get('/api/repos'))).repos).toEqual([]);
    expect((await server.get('/api/status?repo=shop')).status).toBe(404);
  });

  it('refuses home itself, outside folders, files and a missing path', async () => {
    server = await start();
    for (const path of [home, makeRoot(), join(home, 'notes.txt'), join(home, 'missing'), 'Projects', '']) {
      const res = await server.post('/api/workspace', { path });
      expect([400, 404]).toContain(res.status);
    }
    expect(readFileSync(envFile, 'utf8')).toBe('PORT=4317\n');
  });

  it('cannot change a workspace locked by the environment', async () => {
    server = await start({ unconfigured: false, root: join(home, 'Projects'), rootLocked: true });
    expect((await json(await server.get('/api/meta'))).rootLocked).toBe(true);
    expect((await server.post('/api/workspace', { path: join(home, 'Documents') })).status).toBe(409);
    expect(readFileSync(envFile, 'utf8')).toBe('PORT=4317\n');
  });

  it('waits for a running network job', async () => {
    const hang = await hangingServer();
    try {
      server = await start({ unconfigured: false, root: join(home, 'Projects') });
      expect((await server.post('/api/clone', { url: hang.url(), folder: 'slow' })).status).toBe(200);
      expect((await server.post('/api/workspace', { path: join(home, 'Documents') })).status).toBe(409);
      await server.post('/api/job/cancel', {});
    } finally {
      await hang.close();
    }
  });
});
