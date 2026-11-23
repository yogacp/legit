import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { candidatesFor, launch, pullRequestUrl, webUrlOf } from '../server/open.js';
import { makeRepo, sh, startServer } from './helpers.js';

describe('webUrlOf', () => {
  it.each([
    ['https://git.example.com/team/app.git', 'https://git.example.com/team/app'],
    ['https://user:secret@git.example.com/team/app.git', 'https://git.example.com/team/app'],
    ['https://token@github.com/me/app/', 'https://github.com/me/app'],
    ['http://intranet.local/me/app.git', 'http://intranet.local/me/app'],
    ['git@github.com:me/app.git', 'https://github.com/me/app'],
    ['git@git.example.com:group/sub/app.git', 'https://git.example.com/group/sub/app'],
    ['ssh://git@git.example.com:2222/team/app.git', 'https://git.example.com/team/app'],
    ['HTTPS://GIT.EXAMPLE.COM/Team/App.git', 'https://git.example.com/Team/App'],
  ])('turns %s into a page', (input, expected) => {
    expect(webUrlOf(input)).toBe(expected);
  });

  it.each([
    '/srv/git/app.git',
    'C:\\repos\\app.git',
    'file:///srv/git/app.git',
    'git://example.com/app.git',
    'ftp://example.com/app.git',
    'javascript://example.com/%0aalert(1)',
    'https://example.com/a b',
    'https://example.com/a?x=1',
    'https://example.com/a#frag',
    'https://exa mple.com/a',
    'https://-evil.com/a',
    '',
    null,
    undefined,
  ])('gives nothing for %j', (input) => {
    expect(webUrlOf(input)).toBe(null);
  });

  it('never keeps credentials or a port', () => {
    const url = webUrlOf('https://user:p%40ss@git.example.com:8443/team/app.git');
    expect(url).not.toMatch(/user|p%40ss|8443|@/);
  });
});

describe('pullRequestUrl', () => {
  it('uses each host\'s own page and encodes the branch', () => {
    expect(pullRequestUrl('https://github.com/me/app', 'feat/login')).toBe('https://github.com/me/app/compare/feat/login?expand=1');
    expect(pullRequestUrl('https://bitbucket.org/me/app', 'feat/login')).toBe('https://bitbucket.org/me/app/pull-requests/new?source=feat%2Flogin');
    expect(pullRequestUrl('https://git.example.com/team/app', 'feat/a b&c')).toBe(
      'https://git.example.com/team/app/-/merge_requests/new?merge_request%5Bsource_branch%5D=feat%2Fa%20b%26c',
    );
    expect(pullRequestUrl('https://github.com/me/app', 'x?y#z')).not.toMatch(/[?#].*[?#]/);
  });
});

describe('candidatesFor', () => {
  it('keeps the target in its own argument or as the working folder, never in a shell string', () => {
    const target = '/Users/me/my repo; rm -rf';
    expect(candidatesFor('folder', target, 'darwin')).toEqual([['open', [target]]]);
    expect(candidatesFor('terminal', target, 'darwin')).toEqual([['open', ['-a', 'Terminal', target]]]);
    expect(candidatesFor('file', target, 'darwin')).toEqual([['open', ['-t', target]]]);
    expect(candidatesFor('url', 'https://x.example/a', 'linux')).toEqual([['xdg-open', ['https://x.example/a']]]);
    expect(candidatesFor('folder', 'C:\\work\\app', 'win32')).toEqual([['explorer.exe', ['C:\\work\\app']]]);
    for (const platform of ['win32', 'linux']) {
      for (const [, args, options] of candidatesFor('terminal', target, platform)) {
        expect(options).toEqual({ cwd: target });
        expect(args.join(' ')).not.toContain('rm -rf;');
      }
    }
    expect(candidatesFor('terminal', target, 'win32').map(([cmd]) => cmd)).toEqual(['wt.exe', 'cmd.exe']);
  });
});

describe('launch', () => {
  it('starts the first program that exists and fails clearly when none does', async () => {
    await expect(launch([['legit-no-such-program-1', []], [process.execPath, ['-e', '0']]])).resolves.toBeUndefined();
    await expect(launch([['legit-no-such-program-1', []], ['legit-no-such-program-2', []]])).rejects.toMatchObject({ status: 501 });
    await expect(launch([])).rejects.toMatchObject({ status: 501 });
  });
});

describe('open routes', () => {
  let repo;
  let server;
  let opened;
  const opener = async (kind, target) => {
    opened.push([kind, target]);
  };
  const json = async (res) => res.json();

  beforeEach(async () => {
    opened = [];
    repo = makeRepo();
    sh(repo, 'remote', 'add', 'origin', 'https://user:secret@git.example.com/team/app.git');
    server = await startServer(repo, { canOpen: true, opener });
  });
  afterEach(() => server.close());

  it('reports the remote page without credentials', async () => {
    const info = await json(await server.get('/api/open/info'));
    expect(info).toEqual({ enabled: true, remote: { name: 'origin', url: 'https://git.example.com/team/app' }, remotes: ['origin'] });
    expect(JSON.stringify(info)).not.toContain('secret');
  });

  it('opens the remote page, the folder, a terminal, the config file and a pull request page', async () => {
    expect((await server.post('/api/open', { target: 'remote' })).status).toBe(200);
    expect((await server.post('/api/open', { target: 'folder' })).status).toBe(200);
    expect((await server.post('/api/open', { target: 'terminal' })).status).toBe(200);
    expect((await server.post('/api/open', { target: 'config' })).status).toBe(200);
    sh(repo, 'branch', 'feat/login');
    expect((await server.post('/api/open', { target: 'pull-request', branch: 'feat/login' })).status).toBe(200);
    const real = (await import('node:fs')).realpathSync(repo);
    expect(opened).toEqual([
      ['url', 'https://git.example.com/team/app'],
      ['folder', real],
      ['terminal', real],
      ['file', join(real, '.git', 'config')],
      ['url', 'https://git.example.com/team/app/-/merge_requests/new?merge_request%5Bsource_branch%5D=feat%2Flogin'],
    ]);
  });

  it('takes the page from the repository, never from the request', async () => {
    const res = await server.post('/api/open', { target: 'remote', url: 'https://evil.example', remote: 'nope' });
    expect(res.status).toBe(400);
    expect((await server.post('/api/open', { target: 'pull-request', branch: 'ghost' })).status).toBe(404);
    expect((await server.post('/api/open', { target: 'pull-request', branch: '--all' })).status).toBe(400);
    expect((await server.post('/api/open', { target: 'program' })).status).toBe(400);
    expect((await server.post('/api/open', {})).status).toBe(400);
    expect(opened).toEqual([]);
  });

  it('says so when the remote has no web page', async () => {
    sh(repo, 'remote', 'set-url', 'origin', '/srv/git/app.git');
    expect((await json(await server.get('/api/open/info'))).remote).toBe(null);
    expect((await server.post('/api/open', { target: 'remote' })).status).toBe(409);
    sh(repo, 'remote', 'remove', 'origin');
    expect((await server.post('/api/open', { target: 'remote' })).status).toBe(409);
  });

  it('is refused when the server is not on this computer', async () => {
    const remote = await startServer(repo, { opener });
    try {
      expect((await json(await remote.get('/api/open/info'))).enabled).toBe(false);
      for (const target of ['remote', 'folder', 'terminal', 'config']) {
        expect((await remote.post('/api/open', { target })).status).toBe(403);
      }
      expect(opened).toEqual([]);
    } finally {
      await remote.close();
    }
  });
});
