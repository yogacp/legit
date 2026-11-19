import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { HttpError } from '../server/validate.js';
import { createWorkspace, listRepos, safeRelative } from '../server/workspace.js';
import { makeRepo, makeRoot, startServer } from './helpers.js';

describe('safeRelative', () => {
  it.each(['../x', 'a/../../b', '/etc', 'C:\\Windows', 'C:/x', 'a//b', './a', 'a\\..\\b', '', 'a\0b'])('rejects %j', (value) => {
    expect(() => safeRelative(value)).toThrow(HttpError);
  });

  it('accepts nested relative names and the root marker', () => {
    expect(safeRelative('org/repo')).toBe('org/repo');
    expect(safeRelative('.')).toBe('.');
  });
});

describe('listRepos', () => {
  it('finds repositories two levels deep and skips hidden and dependency folders', async () => {
    const root = makeRoot();
    makeRepo({ root, name: 'alpha', commit: false });
    makeRepo({ root, name: 'team/beta', commit: false });
    makeRepo({ root, name: 'a/b/too-deep', commit: false });
    makeRepo({ root, name: '.hidden', commit: false });
    makeRepo({ root, name: 'node_modules/pkg', commit: false });
    mkdirSync(join(root, 'plain-folder'));

    expect(await listRepos(root)).toEqual(['alpha', 'team/beta']);
  });

  it('lists the root itself when it is a repository', async () => {
    const repo = makeRepo();
    expect(await listRepos(repo)).toEqual(['.']);
  });
});

describe('resolveRepo', () => {
  it('rejects a symlink that leads outside the workspace', async () => {
    const outside = makeRepo();
    const root = makeRoot();
    symlinkSync(outside, join(root, 'escape'));
    const workspace = createWorkspace(root);
    await expect(workspace.resolveRepo('escape')).rejects.toMatchObject({ status: 400 });
  });

  it('rejects folders that are not repositories and subfolders of a repository', async () => {
    const root = makeRoot();
    const repo = makeRepo({ root, name: 'demo' });
    mkdirSync(join(repo, 'src'));
    writeFileSync(join(repo, 'src', 'x.js'), '');
    mkdirSync(join(root, 'plain'));
    const workspace = createWorkspace(root);

    await expect(workspace.resolveRepo('plain')).rejects.toMatchObject({ status: 404 });
    await expect(workspace.resolveRepo('missing')).rejects.toMatchObject({ status: 404 });
    await expect(workspace.resolveRepo('demo/src')).rejects.toMatchObject({ status: 400 });
    expect(await workspace.resolveRepo('demo')).toBe(repo);
  });

  it('keeps clone targets inside the workspace', () => {
    const root = makeRoot();
    const outside = makeRoot();
    symlinkSync(outside, join(root, 'link'));
    const workspace = createWorkspace(root);

    expect(workspace.targetPath('team/new-repo').rel).toBe('team/new-repo');
    expect(() => workspace.targetPath('../x')).toThrow(HttpError);
    expect(() => workspace.targetPath('.')).toThrow(HttpError);
    expect(() => workspace.targetPath('link/inside-symlink')).toThrow(HttpError);
  });
});

describe('repo selection over http', () => {
  let server;
  afterEach(() => server?.close());

  it('lists repositories and requires a valid repo parameter on repo routes', async () => {
    const root = makeRoot();
    makeRepo({ root, name: 'one' });
    makeRepo({ root, name: 'two' });
    server = await startServer(null, { root, repoName: null });

    expect((await (await server.get('/api/repos')).json()).repos).toEqual(['one', 'two']);
    expect((await server.get('/api/status')).status).toBe(400);
    expect((await server.get('/api/status?repo=../one')).status).toBe(400);
    expect((await server.get('/api/status?repo=one&repo=two')).status).toBe(400);
    expect((await server.get('/api/status?repo=nope')).status).toBe(404);

    const status = await (await server.get('/api/status?repo=two')).json();
    expect(status.branch).toBe('main');
  });

  it('reports the workspace root in meta without exposing the token', async () => {
    const root = makeRoot();
    server = await startServer(null, { root, repoName: null });
    const meta = await (await server.get('/api/meta')).json();
    expect(meta.root).toContain('lazygit-ui-root-');
    expect(meta.protocols).toEqual(['https', 'ssh']);
    expect(JSON.stringify(meta)).not.toContain('test-token');
  });
});
