import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { isFilesystemRoot, isSystemPath } from '../server/workspace-root.js';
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

const NO_SHARED = { places: [], parents: [] };
const start = (options = {}) => startServer(null, { unconfigured: true, repoName: null, home, envFile, sharedPlaces: NO_SHARED, ...options });
const readOnlyFolder = () => {
  const dir = join(makeRoot(), 'locked');
  mkdirSync(dir);
  chmodSync(dir, 0o555);
  return dir;
};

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
  it('lists only visible folders of home, marking repositories, and can go up from home', async () => {
    server = await start();
    const listing = await json(await server.get('/api/fs/dirs'));
    expect(listing).toMatchObject({ display: '~', canChoose: false, reason: expect.stringMatching(/not the home folder itself/) });
    expect(listing.parent).toBe(dirname(listing.path));
    expect(listing.entries.map((e) => e.name)).toEqual(['Documents', 'Projects']);

    const projects = await json(await server.get(`/api/fs/dirs?path=${encodeURIComponent(listing.entries[1].path)}`));
    expect(projects).toMatchObject({ display: join('~', 'Projects'), canChoose: true, reason: null });
    expect(projects.entries).toEqual([expect.objectContaining({ name: 'shop', isRepo: true })]);
    expect(projects.parent).toBe(listing.path);
    expect(projects.crumbs).toEqual([
      { label: '~', path: listing.path },
      { label: 'Projects', path: join(listing.path, 'Projects') },
    ]);
  });

  it('browses folders outside home with crumbs from the top of the disk', async () => {
    server = await start();
    const outside = realpathSync(makeRoot());
    mkdirSync(join(outside, 'Code'));
    const listing = await json(await server.get(`/api/fs/dirs?path=${encodeURIComponent(outside)}`));
    expect(listing).toMatchObject({ path: outside, display: outside, canChoose: true, parent: dirname(outside) });
    expect(listing.entries.map((e) => e.name)).toEqual(['Code']);
    expect(listing.crumbs[0]).toEqual({ label: '/', path: '/' });
    expect(listing.crumbs.at(-1).path).toBe(outside);

    const top = await json(await server.get('/api/fs/dirs?path=%2F'));
    expect(top).toMatchObject({ path: '/', parent: null, canChoose: false, reason: expect.stringMatching(/top of the disk/) });
  });

  it('refuses relative paths, files and missing folders', async () => {
    server = await start();
    expect((await server.get('/api/fs/dirs?path=Projects')).status).toBe(400);
    expect((await server.get(`/api/fs/dirs?path=${encodeURIComponent(join(home, 'notes.txt'))}`)).status).toBe(400);
    expect((await server.get(`/api/fs/dirs?path=${encodeURIComponent(join(home, 'missing'))}`)).status).toBe(404);
  });

  it('follows symlinks to the real folder and judges that folder', async () => {
    const outside = makeRoot();
    symlinkSync(outside, join(home, 'elsewhere'));
    symlinkSync('/etc', join(home, 'system-link'));
    server = await start();
    const names = (await json(await server.get('/api/fs/dirs'))).entries.map((e) => e.name);
    expect(names).toEqual(expect.arrayContaining(['elsewhere', 'system-link']));
    expect((await json(await server.get(`/api/fs/dirs?path=${encodeURIComponent(join(home, 'elsewhere'))}`))).canChoose).toBe(true);
    const system = await json(await server.get(`/api/fs/dirs?path=${encodeURIComponent(join(home, 'system-link'))}`));
    expect(system).toMatchObject({ canChoose: false, reason: 'This is a system folder' });
  });

  it('suggests common folders in home that exist', async () => {
    server = await start();
    const { suggestions } = await json(await server.get('/api/fs/suggestions'));
    expect(suggestions.map((s) => s.display)).toEqual([join('~', 'Projects'), join('~', 'Documents')]);
  });

  it('suggests shared places outside home that exist and can be read, but no system folders', async () => {
    const outside = realpathSync(makeRoot());
    const srv = join(outside, 'srv');
    const mnt = join(outside, 'mnt');
    mkdirSync(srv);
    mkdirSync(join(mnt, 'data'), { recursive: true });
    mkdirSync(join(mnt, '.snapshots'));
    writeFileSync(join(mnt, 'readme.txt'), 'not a folder');
    server = await start({ sharedPlaces: { places: [srv, join(outside, 'missing'), '/etc', '/usr/local'], parents: [mnt, join(outside, 'no-such-parent')] } });
    const { suggestions } = await json(await server.get('/api/fs/suggestions'));
    expect(suggestions.map((s) => s.path)).toEqual([join(home, 'Projects'), join(home, 'Documents'), srv, join(mnt, 'data')].map((p) => realpathSync(p)));
    expect(suggestions.at(-1).display).toBe(join(mnt, 'data'));
  });
});

describe('creating folders', () => {
  it('creates folders inside or outside home and refuses bad names and places', async () => {
    server = await start();
    const res = await server.post('/api/fs/mkdir', { parent: home, name: 'Code Work' });
    expect(res.status).toBe(200);
    expect(existsSync(join(home, 'Code Work'))).toBe(true);
    expect((await server.post('/api/fs/mkdir', { parent: home, name: 'Code Work' })).status).toBe(409);
    for (const name of ['..', '.secret', '-x', 'a/b', 'a\\b', '', 'x'.repeat(101), 'trailing.']) {
      expect((await server.post('/api/fs/mkdir', { parent: home, name })).status).toBe(400);
    }
    const outside = makeRoot();
    expect((await server.post('/api/fs/mkdir', { parent: outside, name: 'shared' })).status).toBe(200);
    expect(existsSync(join(outside, 'shared'))).toBe(true);
    expect((await server.post('/api/fs/mkdir', { parent: '/usr', name: 'nope' })).status).toBe(400);
    expect((await server.post('/api/fs/mkdir', { parent: readOnlyFolder(), name: 'nope' })).status).toBe(400);
  });
});

describe('choosing the workspace', () => {
  it('switches the workspace, saves it to .env and lists its repositories', async () => {
    server = await start();
    const projects = join(home, 'Projects');
    const res = await server.post('/api/workspace', { path: projects });
    expect(res.status).toBe(200);
    expect((await json(res)).root).toBe(join('~', 'Projects'));
    expect(readFileSync(envFile, 'utf8')).toBe(`PORT=4317\nLEGIT_ROOT=${projects}\n`);
    expect((await json(await server.get('/api/meta'))).rootPath).toBe(projects);
    expect((await json(await server.get('/api/repos'))).repos).toEqual(['shop']);
    expect((await server.get('/api/status?repo=shop')).status).toBe(200);

    expect((await server.post('/api/workspace', { path: join(home, 'Documents') })).status).toBe(200);
    expect((await json(await server.get('/api/repos'))).repos).toEqual([]);
    expect((await server.get('/api/status?repo=shop')).status).toBe(404);
  });

  it('accepts a writable folder outside home', async () => {
    server = await start();
    const outside = realpathSync(makeRoot());
    makeRepo({ root: outside, name: 'api' });
    const res = await server.post('/api/workspace', { path: outside });
    expect(res.status).toBe(200);
    expect(await json(res)).toEqual({ root: outside, rootPath: outside });
    expect(readFileSync(envFile, 'utf8')).toBe(`PORT=4317\nLEGIT_ROOT=${outside}\n`);
    expect((await json(await server.get('/api/repos'))).repos).toEqual(['api']);
  });

  it('refuses home itself, the top of the disk, system folders, read-only folders, files and missing paths', async () => {
    server = await start();
    const refused = [home, '/', '/etc', '/usr/local', '/var', readOnlyFolder(), join(home, 'notes.txt'), join(home, 'missing'), 'Projects', ''];
    for (const path of refused) {
      const res = await server.post('/api/workspace', { path });
      expect([400, 404], path).toContain(res.status);
    }
    expect((await json(await server.post('/api/workspace', { path: '/etc' }))).error).toBe('This is a system folder');
    expect((await json(await server.post('/api/workspace', { path: readOnlyFolder() }))).error).toBe('You cannot write to this folder');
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

describe('system folders', () => {
  it('knows the Linux and macOS system areas, and allows the places teams use', () => {
    for (const p of ['/etc', '/etc/nginx', '/usr', '/usr/local/src', '/proc/1', '/var', '/var/lib/docker', '/var/log', '/home', '/boot']) {
      expect(isSystemPath(p, 'linux'), p).toBe(true);
    }
    for (const p of ['/var/www', '/var/www/site', '/srv/git', '/opt/apps', '/data/code', '/mnt/data/Code', '/media/henda/disk', '/home/henda/code', '/etcetera', '/usrlocal']) {
      expect(isSystemPath(p, 'linux'), p).toBe(false);
    }
    for (const p of ['/System', '/system/library', '/Library/Developer', '/Applications/Xcode.app', '/private/etc', '/Users', '/private/var/db/x']) {
      expect(isSystemPath(p, 'darwin'), p).toBe(true);
    }
    for (const p of ['/Volumes/Data/Code', '/Users/Shared/repos', '/private/var/folders/x', '/opt/homebrew-free']) {
      expect(isSystemPath(p, 'darwin'), p).toBe(false);
    }
  });

  it('knows the Windows system folders on any drive, without caring about case', () => {
    for (const p of ['C:\\Windows', 'c:\\windows\\System32', 'C:\\Program Files\\Git', 'D:\\Program Files (x86)', 'C:\\ProgramData\\x']) {
      expect(isSystemPath(p, 'win32'), p).toBe(true);
    }
    for (const p of ['D:\\Code', 'C:\\Users\\henda\\code', 'E:\\Windows-backup', 'C:\\']) {
      expect(isSystemPath(p, 'win32'), p).toBe(false);
    }
  });

  it('recognises the top of a disk', () => {
    expect(isFilesystemRoot('/', 'linux')).toBe(true);
    expect(isFilesystemRoot('/mnt', 'linux')).toBe(false);
    expect(isFilesystemRoot('C:\\', 'win32')).toBe(true);
    expect(isFilesystemRoot('D:\\', 'win32')).toBe(true);
    expect(isFilesystemRoot('D:\\Code', 'win32')).toBe(false);
  });
});
