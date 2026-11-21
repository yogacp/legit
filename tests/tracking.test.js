import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ignoreRule } from '../server/tracking.js';
import { makeRepo, sh, startServer, write } from './helpers.js';

let repo;
let server;
const json = async (res) => res.json();
const status = () => sh(repo, 'status', '--porcelain', '--untracked-files=all').trim().split('\n').filter(Boolean);

beforeEach(async () => {
  repo = makeRepo();
  server = await startServer(repo);
});
afterEach(() => server.close());

describe('ignoreRule', () => {
  it('matches exactly one path from the root', () => {
    expect(ignoreRule('a.txt')).toBe('/a.txt');
    expect(ignoreRule('dir/sub/file.log')).toBe('/dir/sub/file.log');
    expect(ignoreRule('star*.txt')).toBe('/star\\*.txt');
    expect(ignoreRule('q?[x].txt')).toBe('/q\\?\\[x\\].txt');
    expect(ignoreRule('back\\slash')).toBe('/back\\\\slash');
    expect(ignoreRule('#hash')).toBe('/#hash');
    expect(ignoreRule('!bang')).toBe('/!bang');
    expect(ignoreRule('trail  ')).toBe('/trail\\ \\ ');
    expect(() => ignoreRule('a\nb')).toThrow();
  });
});

describe('stop tracking', () => {
  it('removes files from the index and keeps them on disk, after confirmation', async () => {
    write(repo, 'secret.env', 'x\n');
    sh(repo, 'add', '.');
    sh(repo, '-c', 'user.name=T', '-c', 'user.email=t@e', 'commit', '-q', '-m', 'add env');

    expect((await server.post('/api/untrack', { paths: ['secret.env'] })).status).toBe(400);
    expect((await server.post('/api/untrack', { paths: ['secret.env'], confirm: true })).status).toBe(200);
    expect(readFileSync(join(repo, 'secret.env'), 'utf8')).toBe('x\n');
    expect(status()).toEqual(['D  secret.env', '?? secret.env']);
  });

  it('refuses untracked, unknown and unsafe paths, and treats names literally', async () => {
    write(repo, 'untracked.txt', 'x\n');
    expect((await server.post('/api/untrack', { paths: ['untracked.txt'], confirm: true })).status).toBe(409);
    expect((await server.post('/api/untrack', { paths: ['ghost.txt'], confirm: true })).status).toBe(409);
    expect((await server.post('/api/untrack', { paths: ['../x'], confirm: true })).status).toBe(400);
    expect((await server.post('/api/untrack', { paths: [], confirm: true })).status).toBe(400);
    expect((await server.post('/api/untrack', { paths: ['*'], confirm: true })).status).toBe(409);
    expect(sh(repo, 'ls-files').trim()).toBe('a.txt');
  });
});

describe('ignore', () => {
  it('adds one exact rule to .gitignore, once, and the file disappears from the changes', async () => {
    write(repo, 'build.log', 'x\n');
    write(repo, 'keep.txt', 'y\n');
    expect(await json(await server.post('/api/ignore', { path: 'build.log' }))).toEqual({ ok: true, added: true });
    expect(await json(await server.post('/api/ignore', { path: 'build.log' }))).toEqual({ ok: true, added: false });
    expect(readFileSync(join(repo, '.gitignore'), 'utf8')).toBe('/build.log\n');
    expect(status()).toEqual(['?? .gitignore', '?? keep.txt']);
  });

  it('appends to an existing file, also one without a final newline, and never matches other files', async () => {
    writeFileSync(join(repo, '.gitignore'), 'node_modules');
    write(repo, 'star*.txt', 'x\n');
    write(repo, 'starry.txt', 'y\n');
    expect((await server.post('/api/ignore', { path: 'star*.txt' })).status).toBe(200);
    expect(readFileSync(join(repo, '.gitignore'), 'utf8')).toBe('node_modules\n/star\\*.txt\n');
    expect(status()).toContain('?? starry.txt');
    expect(status().some((line) => line.endsWith('star*.txt'))).toBe(false);
  });

  it('refuses tracked files and unsafe paths', async () => {
    expect((await server.post('/api/ignore', { path: 'a.txt' })).status).toBe(409);
    expect((await server.post('/api/ignore', { path: '../x' })).status).toBe(400);
    expect((await server.post('/api/ignore', { path: '/etc/passwd' })).status).toBe(400);
    expect((await server.post('/api/ignore', {})).status).toBe(400);
    expect((await server.post('/api/ignore', { path: 'a\nb' })).status).toBe(400);
  });
});
