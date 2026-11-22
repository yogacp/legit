import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { makeRepo, sh, startServer, write } from './helpers.js';

const ident = ['-c', 'user.name=Test User', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false'];
let repo;
let server;
const json = async (res) => res.json();
const post = (path, body) => server.post(path, body);
const info = async () => json(await server.get('/api/gitflow'));
const branches = () => sh(repo, 'for-each-ref', '--format=%(refname:short)', 'refs/heads').trim().split('\n');
const isAncestor = (a, b) => {
  try {
    sh(repo, 'merge-base', '--is-ancestor', a, b);
    return true;
  } catch {
    return false;
  }
};
const here = () => sh(repo, 'branch', '--show-current').trim();

function commitFile(name, content, message) {
  write(repo, name, content);
  sh(repo, 'add', '-A');
  sh(repo, ...ident, 'commit', '-q', '-m', message);
}

beforeEach(async () => {
  repo = makeRepo();
  server = await startServer(repo);
});
afterEach(() => server.close());

describe('setting git flow up', () => {
  it('starts uninitialised, then creates develop and keeps the settings git-flow (AVH) uses', async () => {
    expect(await info()).toMatchObject({ initialized: false, main: null, current: null });
    expect((await post('/api/gitflow/init', { main: 'main', develop: 'develop' })).status).toBe(200);
    expect(branches()).toEqual(['develop', 'main']);
    expect(sh(repo, 'config', '--local', 'gitflow.branch.master').trim()).toBe('main');
    expect(sh(repo, 'config', '--local', 'gitflow.branch.develop').trim()).toBe('develop');
    expect(sh(repo, 'config', '--local', 'gitflow.prefix.feature').trim()).toBe('feature/');
    expect(await info()).toMatchObject({ initialized: true, main: 'main', develop: 'develop', prefixes: { feature: 'feature/', release: 'release/', hotfix: 'hotfix/', versiontag: '' }, open: { feature: [], release: [], hotfix: [] } });
  });

  it('keeps an existing develop, takes other prefixes and refuses bad settings', async () => {
    sh(repo, 'branch', 'dev');
    expect((await post('/api/gitflow/init', { main: 'main', develop: 'dev', feature: 'feat/', release: 'rel/', hotfix: 'fix/', versiontag: 'v' })).status).toBe(200);
    expect(await info()).toMatchObject({ develop: 'dev', prefixes: { feature: 'feat/', versiontag: 'v' } });
    for (const body of [
      { main: 'main', develop: 'main' },
      { main: 'ghost', develop: 'develop' },
      { main: 'main', develop: 'bad..name' },
      { main: 'main', develop: '-x' },
      { main: 'main', develop: 'develop', feature: 'feature' },
      { main: 'main', develop: 'develop', feature: '../' },
      { main: 'main', develop: 'develop', feature: 'a/', release: 'a/' },
      { main: 'main', develop: 'develop', versiontag: 'v 1' },
    ]) {
      expect((await post('/api/gitflow/init', body)).status, JSON.stringify(body)).toBe(body.main === 'ghost' ? 404 : 400);
    }
  });
});

describe('features', () => {
  beforeEach(async () => {
    await post('/api/gitflow/init', { main: 'main', develop: 'develop' });
  });

  it('starts from develop, shows as current and finishes with a merge commit and no leftover branch', async () => {
    expect(await json(await post('/api/gitflow/start', { type: 'feature', name: 'login' }))).toEqual({ ok: true, branch: 'feature/login' });
    expect(here()).toBe('feature/login');
    expect((await info()).current).toEqual({ type: 'feature', name: 'login' });
    expect((await info()).open.feature).toEqual(['login']);
    commitFile('login.txt', 'login\n', 'add login');

    expect(await json(await post('/api/gitflow/finish', { type: 'feature', name: 'login' }))).toEqual({ ok: true, branch: 'develop', deleted: true, tag: null });
    expect(here()).toBe('develop');
    expect(branches()).toEqual(['develop', 'main']);
    expect(readFileSync(join(repo, 'login.txt'), 'utf8')).toBe('login\n');
    expect(sh(repo, 'log', '-1', '--format=%s').trim()).toBe("Merge branch 'feature/login' into develop");
    expect(sh(repo, 'log', 'main', '--format=%s').trim()).toBe('initial');
  });

  it('can keep the branch', async () => {
    await post('/api/gitflow/start', { type: 'feature', name: 'keep' });
    commitFile('k.txt', 'k\n', 'work');
    expect((await json(await post('/api/gitflow/finish', { type: 'feature', name: 'keep', keep: true }))).deleted).toBe(false);
    expect(branches()).toContain('feature/keep');
  });

  it('refuses names, repeats, uncommitted changes and a repository that is not set up', async () => {
    for (const name of ['', '-x', '../x', 'a b', 'a..b', '.hidden', 5]) expect((await post('/api/gitflow/start', { type: 'feature', name })).status, String(name)).toBe(400);
    expect((await post('/api/gitflow/start', { type: 'support', name: 'x' })).status).toBe(400);
    await post('/api/gitflow/start', { type: 'feature', name: 'one' });
    sh(repo, 'switch', '-q', 'develop');
    expect((await post('/api/gitflow/start', { type: 'feature', name: 'one' })).status).toBe(409);
    write(repo, 'a.txt', 'dirty\n');
    expect((await post('/api/gitflow/start', { type: 'feature', name: 'two' })).status).toBe(409);
    expect((await post('/api/gitflow/finish', { type: 'feature', name: 'one' })).status).toBe(409);
    expect((await post('/api/gitflow/finish', { type: 'feature', name: 'ghost' })).status).toBe(404);

    const bare = makeRepo({ name: 'plain' });
    const plain = await startServer(bare);
    try {
      expect((await plain.post('/api/gitflow/start', { type: 'feature', name: 'x' })).status).toBe(409);
    } finally {
      await plain.close();
    }
  });
});

describe('releases and hotfixes', () => {
  beforeEach(async () => {
    await post('/api/gitflow/init', { main: 'main', develop: 'develop', versiontag: 'v' });
  });

  it('merge into main, tag it, merge back into develop and clean up', async () => {
    sh(repo, 'switch', '-q', 'develop');
    commitFile('dev.txt', 'dev\n', 'work on develop');
    await post('/api/gitflow/start', { type: 'release', name: '1.0.0' });
    expect(here()).toBe('release/1.0.0');
    commitFile('notes.txt', 'notes\n', 'release notes');

    expect(await json(await post('/api/gitflow/finish', { type: 'release', name: '1.0.0', message: 'First release' }))).toEqual({ ok: true, branch: 'develop', deleted: true, tag: 'v1.0.0' });
    expect(sh(repo, 'tag', '-n1', '-l', 'v1.0.0').trim()).toContain('First release');
    expect(sh(repo, 'rev-parse', 'v1.0.0^{commit}').trim()).toBe(sh(repo, 'rev-parse', 'main').trim());
    expect(isAncestor('main', 'develop')).toBe(true);
    expect(readFileSync(join(repo, 'notes.txt'), 'utf8')).toBe('notes\n');
    expect(branches()).toEqual(['develop', 'main']);
  });

  it('a hotfix starts from main', async () => {
    sh(repo, 'switch', '-q', 'develop');
    commitFile('dev.txt', 'dev\n', 'unreleased work');
    await post('/api/gitflow/start', { type: 'hotfix', name: '1.0.1' });
    expect(isAncestor('develop', 'hotfix/1.0.1')).toBe(false);
    commitFile('fix.txt', 'fix\n', 'the fix');
    expect((await json(await post('/api/gitflow/finish', { type: 'hotfix', name: '1.0.1' }))).tag).toBe('v1.0.1');
    expect(sh(repo, 'show', 'main:fix.txt')).toBe('fix\n');
    expect(sh(repo, 'show', 'develop:fix.txt')).toBe('fix\n');
    expect(sh(repo, 'show', 'develop:dev.txt')).toBe('dev\n');
    expect(() => sh(repo, 'show', 'main:dev.txt')).toThrow();
  });

  it('stops at a conflict and carries on from there once it is resolved', async () => {
    await post('/api/gitflow/start', { type: 'release', name: '2.0' });
    commitFile('a.txt', 'release side\n', 'release change');
    sh(repo, 'switch', '-q', 'main');
    commitFile('a.txt', 'main side\n', 'main change');
    sh(repo, 'switch', '-q', 'release/2.0');

    const conflict = await post('/api/gitflow/finish', { type: 'release', name: '2.0' });
    expect(conflict.status).toBe(409);
    expect(await json(conflict)).toMatchObject({ code: 'conflict' });
    expect(here()).toBe('main');
    expect((await post('/api/gitflow/finish', { type: 'release', name: '2.0' })).status).toBe(409);

    write(repo, 'a.txt', 'resolved\n');
    sh(repo, 'add', '-A');
    sh(repo, ...ident, 'commit', '-q', '--no-edit');
    expect(await json(await post('/api/gitflow/finish', { type: 'release', name: '2.0' }))).toEqual({ ok: true, branch: 'develop', deleted: true, tag: 'v2.0' });
    expect(sh(repo, 'show', 'develop:a.txt')).toBe('resolved\n');
    expect(branches()).toEqual(['develop', 'main']);
  });
});
