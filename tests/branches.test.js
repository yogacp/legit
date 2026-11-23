import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { makeRepo, makeRoot, sh, startServer, waitFor, write } from './helpers.js';

let repo;
let server;

const ident = ['-c', 'user.name=Test User', '-c', 'user.email=test@example.com'];
const json = async (res) => res.json();
const heads = () => sh(repo, 'for-each-ref', '--format=%(refname:short)', 'refs/heads').trim().split('\n');

beforeEach(async () => {
  repo = makeRepo();
  sh(repo, 'branch', 'topic');
  server = await startServer(repo);
});
afterEach(() => server.close());

describe('rename', () => {
  it('renames a branch and refuses bad, existing and unknown names', async () => {
    expect((await server.post('/api/branch/rename', { name: 'topic', newName: 'renamed' })).status).toBe(200);
    expect(heads()).toEqual(['main', 'renamed']);
    sh(repo, 'branch', 'other');
    expect((await server.post('/api/branch/rename', { name: 'renamed', newName: 'other' })).status).toBe(409);
    expect((await server.post('/api/branch/rename', { name: 'renamed', newName: 'bad..name' })).status).toBe(400);
    expect((await server.post('/api/branch/rename', { name: 'renamed', newName: '-x' })).status).toBe(400);
    expect((await server.post('/api/branch/rename', { name: 'renamed', newName: 'renamed' })).status).toBe(400);
    expect((await server.post('/api/branch/rename', { name: 'ghost', newName: 'x' })).status).toBe(404);
    expect((await server.post('/api/branch/rename', { name: '--all', newName: 'x' })).status).toBe(400);
  });
});

describe('delete', () => {
  it('needs confirmation, deletes a merged branch, and never the current one', async () => {
    expect((await server.post('/api/branch/delete', { name: 'topic' })).status).toBe(400);
    expect(heads()).toContain('topic');
    expect((await server.post('/api/branch/delete', { name: 'topic', confirm: true })).status).toBe(200);
    expect(heads()).toEqual(['main']);
    const current = await server.post('/api/branch/delete', { name: 'main', confirm: true, confirmName: 'main', force: true });
    expect(current.status).toBe(409);
    expect(heads()).toEqual(['main']);
    expect((await server.post('/api/branch/delete', { name: 'ghost', confirm: true })).status).toBe(404);
  });

  it('asks again for a branch with unmerged commits, and wants its name to force it', async () => {
    sh(repo, 'switch', '-q', 'topic');
    write(repo, 'topic.txt', 'x\n');
    sh(repo, 'add', '.');
    sh(repo, ...ident, 'commit', '-q', '-m', 'only on topic');
    sh(repo, 'switch', '-q', 'main');

    const refused = await server.post('/api/branch/delete', { name: 'topic', confirm: true });
    expect(refused.status).toBe(409);
    expect(await json(refused)).toMatchObject({ code: 'unmerged' });
    expect((await server.post('/api/branch/delete', { name: 'topic', confirm: true, force: true, confirmName: 'nope' })).status).toBe(400);
    expect(heads()).toContain('topic');
    expect((await server.post('/api/branch/delete', { name: 'topic', confirm: true, force: true, confirmName: 'topic' })).status).toBe(200);
    expect(heads()).toEqual(['main']);
  });

  it('wants the name typed for main and master even when merged', async () => {
    sh(repo, 'switch', '-q', 'topic');
    expect((await server.post('/api/branch/delete', { name: 'main', confirm: true })).status).toBe(400);
    expect((await server.post('/api/branch/delete', { name: 'main', confirm: true, confirmName: 'main' })).status).toBe(200);
    expect(heads()).toEqual(['topic']);
  });

  it('refuses a branch that another worktree has checked out', async () => {
    sh(repo, 'worktree', 'add', '-q', join(makeRoot(), 'wt'), 'topic');
    expect((await server.post('/api/branch/delete', { name: 'topic', confirm: true })).status).toBe(409);
    expect(heads()).toContain('topic');
  });
});

describe('upstream and diff', () => {
  let bare;
  beforeEach(() => {
    bare = join(makeRoot(), 'origin.git');
    sh(repo, 'clone', '-q', '--bare', repo, bare);
    sh(repo, 'remote', 'add', 'origin', bare);
    sh(repo, 'fetch', '-q', 'origin');
  });

  it('sets and removes the upstream, only for remote branches that exist', async () => {
    expect((await server.post('/api/branch/upstream', { name: 'topic', upstream: 'origin/main' })).status).toBe(200);
    expect(sh(repo, 'rev-parse', '--abbrev-ref', 'topic@{upstream}').trim()).toBe('origin/main');
    expect((await server.post('/api/branch/upstream', { name: 'topic', upstream: null })).status).toBe(200);
    expect(() => sh(repo, 'rev-parse', '--abbrev-ref', 'topic@{upstream}')).toThrow();
    expect((await server.post('/api/branch/upstream', { name: 'topic', upstream: 'origin/ghost' })).status).toBe(404);
    expect((await server.post('/api/branch/upstream', { name: 'topic', upstream: '--x' })).status).toBe(400);
    expect((await server.post('/api/branch/upstream', { name: 'ghost', upstream: 'origin/main' })).status).toBe(404);
    expect((await server.post('/api/branch/upstream', { name: 'topic', upstream: null })).status).toBe(409);
  });

  it('shows what another branch, local or remote, changes compared with the current commit', async () => {
    sh(repo, 'switch', '-q', 'topic');
    write(repo, 'topic.txt', 'from topic\n');
    sh(repo, 'add', '.');
    sh(repo, ...ident, 'commit', '-q', '-m', 'topic work');
    sh(repo, 'switch', '-q', 'main');

    const local = await json(await server.get('/api/branch/diff?name=topic'));
    expect(local.text).toContain('+from topic');
    expect(local.text).toContain('topic.txt');
    const remote = await json(await server.get('/api/branch/diff?name=origin/main'));
    expect(remote.text).toBe('');
    expect((await server.get('/api/branch/diff?name=ghost')).status).toBe(404);
    expect((await server.get('/api/branch/diff?name=--all')).status).toBe(400);
  });
});

describe('pushing a branch that is not checked out', () => {
  it('pushes the named branch and sets its upstream', async () => {
    const bare = join(makeRoot(), 'origin.git');
    sh(repo, 'clone', '-q', '--bare', repo, bare);
    sh(repo, 'remote', 'add', 'origin', bare);
    const pushing = await startServer(repo, { cloneProtocols: ['https', 'ssh', 'file'] });
    try {
      sh(repo, 'switch', '-q', 'topic');
      write(repo, 'topic.txt', 'x\n');
      sh(repo, 'add', '.');
      sh(repo, ...ident, 'commit', '-q', '-m', 'topic work');
      sh(repo, 'switch', '-q', 'main');

      expect((await pushing.post('/api/sync', { action: 'push', branch: 'ghost' })).status).toBe(404);
      expect((await pushing.post('/api/sync', { action: 'push', branch: '--all' })).status).toBe(400);
      const start = await pushing.post('/api/sync', { action: 'push', branch: 'topic' });
      expect(start.status).toBe(200);
      const job = await waitFor(async () => {
        const status = await (await pushing.get('/api/job')).json();
        return status.status !== 'running' && status;
      });
      expect(job).toMatchObject({ status: 'done', kind: 'push', branch: 'topic' });
      expect(sh(bare, 'rev-parse', 'topic').trim()).toBe(sh(repo, 'rev-parse', 'topic').trim());
      expect(sh(repo, 'rev-parse', '--abbrev-ref', 'topic@{upstream}').trim()).toBe('origin/topic');
    } finally {
      await pushing.close();
    }
  });
});
