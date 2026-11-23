import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { cloneHint, parseCloneUrl } from '../server/clone.js';
import { HttpError } from '../server/validate.js';
import { hangingServer, makeRepo, makeRoot, sh, startServer, waitFor } from './helpers.js';

describe('parseCloneUrl', () => {
  it.each([
    ['https://git.example.com/team/app.git', 'https', 'app'],
    ['https://github.com/team/app', 'https', 'app'],
    ['git@github.com:team/app.git', 'ssh', 'app'],
    ['ssh://git@git.example.com:2222/team/app.git', 'ssh', 'app'],
  ])('accepts %s', (url, protocol, name) => {
    expect(parseCloneUrl(url)).toMatchObject({ protocol, name });
  });

  it.each([
    'http://git.example.com/team/app.git',
    'file:///etc',
    'ext::sh -c touch% /tmp/pwned',
    'fd::17',
    '-uhttps://x/y.git',
    '--upload-pack=touch /tmp/x',
    'ssh://-oProxyCommand=touch%20x/y',
    'git@-oProxyCommand=x:y',
    'git@host:-y',
    'https://user:token@git.example.com/team/app.git',
    'https://git.example.com/team/app.git extra',
    'https://exa mple.com/x',
    'not a url',
    '',
  ])('rejects %j', (url) => {
    expect(() => parseCloneUrl(url)).toThrow(HttpError);
  });

  it('allows http only when configured', () => {
    expect(parseCloneUrl('http://git.example.com/a.git', ['https', 'http']).protocol).toBe('http');
  });

  it('falls back to a safe folder name', () => {
    expect(parseCloneUrl('https://git.example.com/team/.git').name).toBe('repo');
  });
});

describe('cloneHint for ssh', () => {
  const ssh = { protocol: 'ssh', host: 'gitlab.com' };
  it('points an unknown host to Trust a host and a refused key to ssh-agent', () => {
    expect(cloneHint('Host key verification failed. fatal: Could not read from remote repository.', ssh)).toMatch(/Trust gitlab\.com first: Settings › SSH keys › Trust a host\./);
    expect(cloneHint('git@gitlab.com: Permission denied (publickey). fatal: Could not read from remote repository.', ssh)).toMatch(/added on gitlab\.com.*ssh-agent/);
  });

  it('leaves every other ssh error alone and never mentions https accounts', () => {
    for (const error of ['ssh: connect to host gitlab.com port 22: Operation timed out fatal: Could not read from remote repository.', 'ssh: Could not resolve hostname x: nodename nor servname provided']) {
      expect(cloneHint(error, ssh)).toBe(error);
    }
    expect(cloneHint('fatal: Authentication failed for x', ssh)).not.toMatch(/account/);
  });
});

describe('clone over http', () => {
  let server;
  let hang;
  afterEach(async () => {
    await server?.close();
    await hang?.close();
    hang = undefined;
  });

  function makeBare() {
    const source = makeRepo();
    const bareRoot = makeRoot();
    const bare = join(bareRoot, 'origin.git');
    sh(bareRoot, 'clone', '-q', '--bare', source, bare);
    return bare;
  }

  it('clones into the workspace, reports progress and lists the new repo', async () => {
    const root = makeRoot();
    const bare = makeBare();
    server = await startServer(null, { root, repoName: null, cloneProtocols: ['https', 'ssh', 'file'] });

    const res = await server.post('/api/clone', { url: `file://${bare}`, folder: 'team/copy' });
    expect(res.status).toBe(200);
    const done = await waitFor(async () => {
      const job = await (await server.get('/api/clone')).json();
      return job.status !== 'running' && job;
    });
    expect(done).toMatchObject({ status: 'done', folder: 'team/copy', percent: 100, error: null });
    expect(existsSync(join(root, 'team', 'copy', 'a.txt'))).toBe(true);
    expect((await (await server.get('/api/repos')).json()).repos).toContain('team/copy');
  });

  it('refuses protocols outside the allowlist even if the URL parses', async () => {
    const root = makeRoot();
    server = await startServer(null, { root, repoName: null });
    const res = await server.post('/api/clone', { url: `file://${makeBare()}` });
    expect(res.status).toBe(400);
  });

  it('refuses a non-empty target folder and a folder outside the workspace', async () => {
    const root = makeRoot();
    mkdirSync(join(root, 'taken'));
    writeFileSync(join(root, 'taken', 'x'), 'x');
    server = await startServer(null, { root, repoName: null, cloneProtocols: ['https', 'file'] });
    const url = `file://${makeBare()}`;

    expect((await server.post('/api/clone', { url, folder: 'taken' })).status).toBe(409);
    expect((await server.post('/api/clone', { url, folder: '../outside' })).status).toBe(400);
    expect((await server.post('/api/clone', { url, folder: '/tmp/abs' })).status).toBe(400);
  });

  it('reports a failed clone with a readable error and removes nothing outside the target', async () => {
    const root = makeRoot();
    server = await startServer(null, { root, repoName: null, cloneProtocols: ['file'] });
    await server.post('/api/clone', { url: 'file:///definitely/not/here.git', folder: 'broken' });
    const job = await waitFor(async () => {
      const j = await (await server.get('/api/clone')).json();
      return j.status !== 'running' && j;
    });
    expect(job.status).toBe('failed');
    expect(job.error).toMatch(/does not exist|not found|Could not/i);
    expect(existsSync(join(root, 'broken'))).toBe(false);
  });

  it('allows one clone at a time and can cancel it', async () => {
    const root = makeRoot();
    hang = await hangingServer();
    server = await startServer(null, { root, repoName: null });
    const first = await server.post('/api/clone', { url: hang.url(), folder: 'slow' });
    expect(first.status).toBe(200);
    expect((await server.post('/api/clone', { url: hang.url('other') })).status).toBe(409);

    expect((await server.post('/api/clone/cancel', {})).status).toBe(200);
    const job = await waitFor(async () => {
      const j = await (await server.get('/api/clone')).json();
      return j.status !== 'running' && j;
    });
    expect(job.status).toBe('cancelled');
    expect((await server.post('/api/clone/cancel', {})).status).toBe(409);
  });

  it('cancels promptly even after git has started its transport helper', async () => {
    const root = makeRoot();
    hang = await hangingServer();
    server = await startServer(null, { root, repoName: null });
    await server.post('/api/clone', { url: hang.url(), folder: 'slow' });
    // give git time to spawn git-remote-https, which used to keep the job "running"
    await new Promise((resolve) => setTimeout(resolve, 1500));
    expect((await (await server.get('/api/clone')).json()).status).toBe('running');
    const started = Date.now();
    await server.post('/api/clone/cancel', {});
    const job = await waitFor(async () => {
      const j = await (await server.get('/api/clone')).json();
      return j.status !== 'running' && j;
    });
    expect(job.status).toBe('cancelled');
    expect(Date.now() - started).toBeLessThan(3000);
    const leftovers = execFileSync('ps', ['-axo', 'args'], { encoding: 'utf8' })
      .split('\n')
      .filter((line) => /\bgit(-remote-https| remote-https| clone)\b/.test(line) && line.includes(hang.url()));
    expect(leftovers).toEqual([]);
  }, 15_000);

  it('times out a clone that takes too long', async () => {
    const root = makeRoot();
    hang = await hangingServer();
    server = await startServer(null, { root, repoName: null, cloneTimeoutMs: 300 });
    await server.post('/api/clone', { url: hang.url(), folder: 'slow' });
    const job = await waitFor(async () => {
      const j = await (await server.get('/api/clone')).json();
      return j.status !== 'running' && j;
    });
    expect(job).toMatchObject({ status: 'failed', error: 'Clone timed out' });
  });
});
