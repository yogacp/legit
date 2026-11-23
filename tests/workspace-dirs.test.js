import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { makeRepo, makeRoot, sh, startServer, waitFor } from './helpers.js';

describe('choosing a destination folder inside the workspace', () => {
  let server;
  let root;
  let outside;

  beforeEach(async () => {
    root = makeRoot();
    outside = realpathSync(mkdtempSync(join(tmpdir(), 'legit-outside-')));
    mkdirSync(join(root, 'team', 'apps'), { recursive: true });
    mkdirSync(join(root, 'team', 'libs'));
    mkdirSync(join(root, 'solo'));
    mkdirSync(join(root, '.hidden'));
    mkdirSync(join(root, 'node_modules'));
    mkdirSync(join(root, 'build'));
    writeFileSync(join(root, 'file.txt'), 'not a folder');
    mkdirSync(join(root, 'existing-repo'));
    sh(join(root, 'existing-repo'), 'init', '-q', '-b', 'main');
    mkdirSync(join(outside, 'elsewhere'));
    symlinkSync(outside, join(root, 'link-out'));
    symlinkSync(join(root, 'team'), join(root, 'link-in'));
    server = await startServer(null, { root, repoName: null, cloneProtocols: ['https', 'ssh', 'file'] });
  });

  afterEach(async () => {
    await server?.close();
    rmSync(outside, { recursive: true, force: true });
  });

  const dirs = async (path) => {
    const res = await server.get(path === undefined ? '/api/workspace/dirs' : `/api/workspace/dirs?path=${encodeURIComponent(path)}`);
    return { status: res.status, body: await res.json() };
  };
  const mkdir = async (body) => {
    const res = await server.post('/api/workspace/mkdir', body);
    return { status: res.status, body: await res.json() };
  };

  it('lists the folders of the workspace root, with the folders it is useful to clone into', async () => {
    const { status, body } = await dirs();
    expect(status).toBe(200);
    expect(body).toMatchObject({ path: root, rel: '', parent: null, canChoose: true, reason: null, truncated: false, listed: true });
    expect(body.entries.map((e) => e.name)).toEqual(['existing-repo', 'link-in', 'solo', 'team']);
    expect(body.entries.find((e) => e.name === 'existing-repo').isRepo).toBe(true);
    expect(body.entries.find((e) => e.name === 'team').isRepo).toBe(false);
    expect(body.crumbs).toHaveLength(1);
    expect(body.crumbs[0].path).toBe(root);
  });

  it('leaves out hidden folders, build folders, files, and links that lead outside the workspace', async () => {
    const names = (await dirs()).body.entries.map((e) => e.name);
    for (const left of ['.hidden', 'node_modules', 'build', 'file.txt', 'link-out']) expect(names).not.toContain(left);
    expect(names).toContain('link-in');
  });

  it('lists a subfolder with its path relative to the workspace, breadcrumbs and a way up', async () => {
    const { status, body } = await dirs(join(root, 'team'));
    expect(status).toBe(200);
    expect(body).toMatchObject({ path: join(root, 'team'), rel: 'team', parent: root, listed: true });
    expect(body.entries.map((e) => e.name)).toEqual(['apps', 'libs']);
    expect(body.crumbs.map((c) => c.path)).toEqual([root, join(root, 'team')]);
    const deeper = (await dirs(join(root, 'team', 'apps'))).body;
    expect(deeper.rel).toBe('team/apps');
    expect(deeper.listed).toBe(false);
    expect(deeper.crumbs.map((c) => c.label).slice(1)).toEqual(['team', 'apps']);
  });

  it.each([
    ['a folder outside the workspace', () => outside, 400],
    ['the parent of the workspace', () => join(root, '..'), 400],
    ['a path with ..', () => `${root}/team/../..`, 400],
    ['a link that leads outside', () => join(root, 'link-out'), 400],
    ['a relative path', () => 'team', 400],
    ['a path with a NUL byte', () => `${root}/team\0x`, 400],
    ['a path that is too long', () => join(root, 'a'.repeat(5000)), 400],
    ['a folder that does not exist', () => join(root, 'nope'), 404],
    ['a file', () => join(root, 'file.txt'), 400],
  ])('refuses %s', async (_what, make, status) => {
    const result = await dirs(make());
    expect(result.status).toBe(status);
    expect(JSON.stringify(result.body)).not.toContain('elsewhere');
  });

  it('refuses a repeated path parameter', async () => {
    const res = await server.get(`/api/workspace/dirs?path=${encodeURIComponent(root)}&path=${encodeURIComponent(outside)}`);
    expect(res.status).toBe(400);
  });

  it('shows at most 500 folders and says when it stopped', async () => {
    mkdirSync(join(root, 'many'));
    for (let n = 0; n < 510; n += 1) mkdirSync(join(root, 'many', `f${String(n).padStart(3, '0')}`));
    const { body } = await dirs(join(root, 'many'));
    expect(body.entries).toHaveLength(500);
    expect(body.truncated).toBe(true);
  });

  it('says a folder cannot be chosen when it is not writable', async () => {
    mkdirSync(join(root, 'locked'));
    chmodSync(join(root, 'locked'), 0o555);
    try {
      const { body } = await dirs(join(root, 'locked'));
      expect(body.canChoose).toBe(process.getuid?.() === 0);
      if (process.getuid?.() !== 0) expect(body.reason).toMatch(/cannot write/i);
    } finally {
      chmodSync(join(root, 'locked'), 0o755);
    }
  });

  it('creates a folder inside the workspace and returns where it is', async () => {
    const { status, body } = await mkdir({ parent: join(root, 'team'), name: 'new apps' });
    expect(status).toBe(200);
    expect(body).toMatchObject({ path: join(root, 'team', 'new apps'), rel: 'team/new apps' });
    expect(existsSync(join(root, 'team', 'new apps'))).toBe(true);
    expect((await dirs(join(root, 'team'))).body.entries.map((e) => e.name)).toContain('new apps');
  });

  it.each([
    ['a name with a slash', { name: 'a/b' }],
    ['a name with a backslash', { name: 'a\\b' }],
    ['a name with ..', { name: '..' }],
    ['a name that starts with a dot', { name: '.git' }],
    ['a name that ends with a dot', { name: 'x.' }],
    ['a name that ends with a space', { name: 'x ' }],
    ['an empty name', { name: '' }],
    ['a name that is too long', { name: 'a'.repeat(101) }],
    ['a name with a control character', { name: 'a\nb' }],
    ['a name that is not text', { name: ['x'] }],
    ['no name', {}],
  ])('refuses to create a folder with %s', async (_what, extra) => {
    const { status } = await mkdir({ parent: join(root, 'team'), ...extra });
    expect(status).toBe(400);
    expect(existsSync(join(root, 'team', 'b'))).toBe(false);
  });

  it('refuses to create a folder outside the workspace, through a link, or without saying where', async () => {
    expect((await mkdir({ parent: outside, name: 'x' })).status).toBe(400);
    expect((await mkdir({ parent: join(root, 'link-out'), name: 'x' })).status).toBe(400);
    expect((await mkdir({ parent: `${root}/team/../..`, name: 'x' })).status).toBe(400);
    expect((await mkdir({ name: 'x' })).status).toBe(400);
    expect((await mkdir({ parent: '', name: 'x' })).status).toBe(400);
    expect(existsSync(join(outside, 'x'))).toBe(false);
  });

  it('does not replace a folder that is already there', async () => {
    writeFileSync(join(root, 'team', 'apps', 'keep.txt'), 'keep');
    const { status, body } = await mkdir({ parent: join(root, 'team'), name: 'apps' });
    expect(status).toBe(409);
    expect(body.error).toMatch(/already exists/);
    expect(existsSync(join(root, 'team', 'apps', 'keep.txt'))).toBe(true);
  });

  it('needs the token like every other route', async () => {
    expect((await server.call('GET', '/api/workspace/dirs', { token: null })).status).toBe(401);
    expect((await server.call('POST', '/api/workspace/mkdir', { body: { parent: root, name: 'x' }, token: null })).status).toBe(401);
  });

  it('answers 409 when no workspace has been chosen yet', async () => {
    const bare = await startServer(null, { unconfigured: true, repoName: null });
    try {
      expect((await bare.get('/api/workspace/dirs')).status).toBe(409);
      expect((await bare.post('/api/workspace/mkdir', { parent: root, name: 'x' })).status).toBe(409);
    } finally {
      await bare.close();
    }
  });

  it('clones into a chosen folder and into a folder made in the picker, never outside the workspace', async () => {
    const source = makeRepo({ name: 'source' });
    const bareRoot = makeRoot();
    const bare = join(bareRoot, 'origin.git');
    sh(bareRoot, 'clone', '-q', '--bare', source, bare);
    const run = async (folder) => {
      const res = await server.post('/api/clone', { url: `file://${bare}`, folder });
      expect(res.status).toBe(200);
      return waitFor(async () => {
        const job = await (await server.get('/api/clone')).json();
        return job.status !== 'running' && job;
      });
    };

    const picked = (await dirs(join(root, 'team'))).body;
    expect(picked).toMatchObject({ rel: 'team', listed: true });
    expect(await run(`${picked.rel}/origin`)).toMatchObject({ status: 'done', folder: 'team/origin' });
    expect(existsSync(join(root, 'team', 'origin', 'a.txt'))).toBe(true);

    const made = (await mkdir({ parent: join(root, 'solo'), name: 'fresh' })).body;
    expect(made.rel).toBe('solo/fresh');
    expect(await run(`${made.rel}/origin`)).toMatchObject({ status: 'done', folder: 'solo/fresh/origin' });
    expect(existsSync(join(root, 'solo', 'fresh', 'origin', 'a.txt'))).toBe(true);

    // a repository more than two folders deep opens, but the repository list does not show it (the picker says so with `listed`)
    expect((await (await server.get('/api/repos')).json()).repos).toEqual(expect.arrayContaining(['team/origin']));
    expect((await (await server.get('/api/repos')).json()).repos).not.toContain('solo/fresh/origin');
    expect((await server.get('/api/status?repo=solo%2Ffresh%2Forigin')).status).toBe(200);

    // the clone route keeps its own boundary, whatever the picker offered
    expect((await server.post('/api/clone', { url: `file://${bare}`, folder: '../escape' })).status).toBe(400);
    expect((await server.post('/api/clone', { url: `file://${bare}`, folder: 'link-out/escape' })).status).toBe(400);
    expect(existsSync(join(outside, 'escape'))).toBe(false);
  });
});
