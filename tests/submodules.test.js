import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { parseGitmodules, parseSubmoduleStatus } from '../server/submodules.js';
import { parseSubtreeDirs } from '../server/subtrees.js';
import { makeRepo, makeRoot, sh, startServer, waitFor, write } from './helpers.js';

const ident = ['-c', 'user.name=Test User', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false'];
const json = async (res) => res.json();
const saved = {};
let root;
let host;
let bare;
let server;

// git blocks the file transport for submodules by default; the tests use local repositories as remotes
beforeAll(() => {
  for (const key of ['GIT_CONFIG_COUNT', 'GIT_CONFIG_KEY_0', 'GIT_CONFIG_VALUE_0']) saved[key] = process.env[key];
  Object.assign(process.env, { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'protocol.file.allow', GIT_CONFIG_VALUE_0: 'always' });
});
afterAll(() => {
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

beforeEach(async () => {
  root = makeRoot();
  host = makeRepo({ root, name: 'host' });
  bare = join(makeRoot(), 'lib.git');
  const lib = makeRepo({ root: makeRoot(), name: 'lib' });
  write(lib, 'lib.txt', 'lib v1\n');
  sh(lib, 'add', '-A');
  sh(lib, ...ident, 'commit', '-q', '-m', 'lib v1');
  sh(root, 'clone', '-q', '--bare', lib, bare);
  server = await startServer(host, { cloneProtocols: ['https', 'ssh', 'file'] });
});
afterEach(() => server.close());

const url = () => `file://${bare}`;
const post = (path, body) => server.post(path, body);
const job = () =>
  waitFor(async () => {
    const status = await json(await server.get('/api/job'));
    return status.status !== 'running' && status.status !== 'idle' && status;
  });
const list = async () => (await json(await server.get('/api/submodules'))).submodules;

describe('parsers', () => {
  it('reads git submodule status and .gitmodules', () => {
    const hash = 'a'.repeat(40);
    expect(parseSubmoduleStatus(` ${hash} libs/a (v1.0)\n-${hash} libs/b\n+${hash} libs/c (heads/main)\nU${hash} libs/d\nnoise\n`)).toEqual([
      { path: 'libs/a', hash, state: 'ok', describe: 'v1.0' },
      { path: 'libs/b', hash, state: 'new', describe: '' },
      { path: 'libs/c', hash, state: 'modified', describe: 'heads/main' },
      { path: 'libs/d', hash, state: 'conflict', describe: '' },
    ]);
    const config = parseGitmodules('submodule.libs/a.path libs/a\nsubmodule.libs/a.url https://x.example/a.git\nsubmodule.dotted.name.path dotted\nsubmodule.dotted.name.branch dev\n');
    expect(config.get('libs/a')).toEqual({ name: 'libs/a', path: 'libs/a', url: 'https://x.example/a.git' });
    expect(config.get('dotted')).toMatchObject({ name: 'dotted.name', branch: 'dev' });
    expect(parseSubtreeDirs('msg\n\ngit-subtree-dir: vendor/lib\ngit-subtree-split: abc\x1eother\x1egit-subtree-dir: vendor/lib/\x1egit-subtree-dir: tools\x1e')).toEqual(['vendor/lib', 'tools']);
  });
});

describe('submodules', () => {
  it('adds one as a background job and lists it', async () => {
    expect(await list()).toEqual([]);
    const start = await post('/api/submodule/add', { url: url(), path: 'libs/lib' });
    expect(start.status).toBe(200);
    expect(await job()).toMatchObject({ status: 'done', kind: 'submodule-add' });
    const [lib] = await list();
    expect(lib).toMatchObject({ path: 'libs/lib', state: 'ok', url: url(), name: 'libs/lib' });
    expect(readFileSync(join(host, 'libs', 'lib', 'lib.txt'), 'utf8')).toBe('lib v1\n');
    expect(sh(host, 'status', '--porcelain').trim().split('\n').sort()).toEqual(['A  .gitmodules', 'A  libs/lib']);
  });

  it('refuses unsafe addresses, paths and branches', async () => {
    for (const body of [
      { url: '/srv/git/lib.git', path: 'x' },
      { url: 'https://user:secret@git.example.com/lib.git', path: 'x' },
      { url: '-oProxyCommand=x', path: 'x' },
      { url: 'ext::sh -c id', path: 'x' },
      { url: url(), path: '../escape' },
      { url: url(), path: '/abs' },
      { url: url(), path: '.git/modules/x' },
      { url: url(), path: '.git' },
      { url: url(), path: '' },
      { url: url(), path: 'ok', branch: '-x' },
      { url: url(), path: 'a.txt' },
    ]) {
      expect((await post('/api/submodule/add', body)).status).toBe(body.path === 'a.txt' ? 409 : 400);
    }
    expect(await list()).toEqual([]);
  });

  it('fetches a missing one again with update, and removes one after confirmation', async () => {
    await post('/api/submodule/add', { url: url(), path: 'lib' });
    await job();
    sh(host, ...ident, 'commit', '-q', '-m', 'add lib');
    sh(host, 'submodule', 'deinit', '-f', 'lib');
    expect((await list())[0].state).toBe('new');
    expect((await post('/api/submodule/update', { path: 'ghost' })).status).toBe(404);
    expect((await post('/api/submodule/update', { path: '../x' })).status).toBe(400);
    expect((await post('/api/submodule/update', { path: 'lib' })).status).toBe(200);
    expect(await job()).toMatchObject({ status: 'done', kind: 'submodule-update' });
    expect((await list())[0].state).toBe('ok');

    expect((await post('/api/submodule/remove', { path: 'lib' })).status).toBe(400);
    expect((await post('/api/submodule/remove', { path: 'ghost', confirm: true })).status).toBe(404);
    expect((await post('/api/submodule/remove', { path: 'lib', confirm: true })).status).toBe(200);
    expect(await list()).toEqual([]);
    expect(existsSync(join(host, 'lib', 'lib.txt'))).toBe(false);
    expect(sh(host, 'status', '--porcelain').trim()).toContain('D  lib');
  });
});

describe('subtrees', () => {
  it('reports whether this git has the command', async () => {
    const res = await json(await server.get('/api/subtrees'));
    expect(res.available).toBe(true);
    expect(res.subtrees).toEqual([]);
  });

  it('adds, pulls and pushes a folder, and remembers where it came from', async () => {
    expect((await post('/api/subtree/add', { prefix: 'vendor/lib', url: url(), ref: 'main', squash: true })).status).toBe(200);
    expect(await job()).toMatchObject({ status: 'done', kind: 'subtree-add' });
    expect(readFileSync(join(host, 'vendor', 'lib', 'lib.txt'), 'utf8')).toBe('lib v1\n');
    const subtrees = await waitFor(async () => {
      const res = (await json(await server.get('/api/subtrees'))).subtrees;
      return res[0]?.url ? res : null;
    });
    expect(subtrees).toEqual([{ prefix: 'vendor/lib', url: url(), ref: 'main' }]);

    const other = join(makeRoot(), 'other');
    sh(root, 'clone', '-q', bare, other);
    write(other, 'lib.txt', 'lib v2\n');
    sh(other, 'add', '-A');
    sh(other, ...ident, 'commit', '-q', '-m', 'lib v2');
    sh(other, 'push', '-q', 'origin', 'HEAD:main');
    expect((await post('/api/subtree/pull', { prefix: 'vendor/lib', url: url(), ref: 'main', squash: true })).status).toBe(200);
    expect(await job()).toMatchObject({ status: 'done', kind: 'subtree-pull' });
    expect(readFileSync(join(host, 'vendor', 'lib', 'lib.txt'), 'utf8')).toBe('lib v2\n');

    write(host, 'vendor/lib/from-host.txt', 'hello\n');
    sh(host, 'add', '-A');
    sh(host, ...ident, 'commit', '-q', '-m', 'change in the host');
    expect((await post('/api/subtree/push', { prefix: 'vendor/lib', url: url(), ref: 'from-host' })).status).toBe(200);
    expect(await job()).toMatchObject({ status: 'done', kind: 'subtree-push' });
    expect(sh(bare, 'ls-tree', '--name-only', 'from-host').trim().split('\n')).toContain('from-host.txt');
  });

  it('refuses bad input, a dirty working copy, unknown folders and existing ones', async () => {
    const good = { prefix: 'vendor/lib', url: url(), ref: 'main' };
    for (const patch of [{ prefix: '../x' }, { prefix: '' }, { prefix: '.git' }, { url: '/srv/lib.git' }, { url: 'https://u:p@x.example/a.git' }, { ref: '' }, { ref: '-x' }, { ref: 'a..b' }, { ref: 'has space' }]) {
      expect((await post('/api/subtree/add', { ...good, ...patch })).status, JSON.stringify(patch)).toBe(400);
    }
    expect((await post('/api/subtree/add', { ...good, prefix: 'a.txt' })).status).toBe(409);
    expect((await post('/api/subtree/pull', good)).status).toBe(404);
    expect((await post('/api/subtree/push', good)).status).toBe(404);
    write(host, 'a.txt', 'dirty\n');
    expect((await post('/api/subtree/add', good)).status).toBe(409);
  });
});
