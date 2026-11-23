import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { accountId, accountOrigin, createHosted } from '../server/hosted.js';
import { makeRepo, startServer } from './helpers.js';

const TOKEN = 'glpat-SECRET-TOKEN-1234567890';
const json = async (res) => res.json();

function reply(body, { status = 200, headers = {} } = {}) {
  return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers });
}

function fakeHost(handler) {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, options });
    return handler(url, options, calls);
  };
  return { fetchImpl, calls };
}

const message = (kind, url, token = TOKEN) => {
  const origin = accountOrigin(kind, url);
  return JSON.stringify({ op: 'account', id: accountId(kind, origin), kind, url, token });
};

describe('account addresses', () => {
  it('accepts only a bare https origin for GitLab and always the API address for GitHub', () => {
    expect(accountOrigin('gitlab', 'https://git.example.com')).toBe('https://git.example.com');
    expect(accountOrigin('gitlab', 'https://git.example.com:8443/')).toBe('https://git.example.com:8443');
    expect(accountOrigin('github', 'https://evil.example/anything')).toBe('https://api.github.com');
    for (const url of ['http://git.example.com', 'https://user:pw@git.example.com', 'https://git.example.com/sub', 'https://git.example.com/?x=1', 'https://git.example.com/#f', 'git.example.com', 'ftp://git.example.com', 'https://', '']) {
      expect(accountOrigin('gitlab', url)).toBe(null);
    }
    expect(accountOrigin('bitbucket', 'https://x.example')).toBe(null);
  });
});

describe('what the app hands over', () => {
  it('keeps an account in memory and never shows its token', () => {
    const hosted = createHosted({ enabled: true });
    expect(hosted.accept(message('gitlab', 'https://git.example.com'))).toBe(true);
    expect(hosted.list()).toEqual([{ id: 'gitlab:git.example.com', kind: 'gitlab', host: 'git.example.com', cloneHost: 'git.example.com' }]);
    expect(JSON.stringify(hosted.list())).not.toContain('SECRET');
    expect(hosted.accept(JSON.stringify({ op: 'forget', id: 'gitlab:git.example.com' }))).toBe(true);
    expect(hosted.list()).toEqual([]);
  });

  it('refuses everything that is not a well-formed message about a matching account', () => {
    const hosted = createHosted({ enabled: true });
    const good = JSON.parse(message('gitlab', 'https://git.example.com'));
    const bad = [
      'not json',
      '[]',
      JSON.stringify({ ...good, op: 'other' }),
      JSON.stringify({ ...good, id: 'gitlab:evil.example.com' }),
      JSON.stringify({ ...good, url: 'http://git.example.com' }),
      JSON.stringify({ ...good, kind: 'bitbucket' }),
      JSON.stringify({ ...good, token: '' }),
      JSON.stringify({ ...good, token: 'has space' }),
      JSON.stringify({ ...good, token: 'x'.repeat(513) }),
      JSON.stringify({ ...good, token: 5 }),
      JSON.stringify({ op: 'forget', id: '../x' }),
      `${message('gitlab', 'https://git.example.com')}${' '.repeat(5000)}`,
      42,
    ];
    for (const line of bad) expect(hosted.accept(line)).toBe(false);
    expect(hosted.list()).toEqual([]);
  });

  it('ignores messages when the server was not started by the desktop app', () => {
    const hosted = createHosted({ enabled: false });
    expect(hosted.accept(message('gitlab', 'https://git.example.com'))).toBe(false);
    expect(hosted.available()).toBe(false);
  });
});

describe('talking to GitLab', () => {
  it('verifies the token and lists projects with the token only in the header', async () => {
    const host = fakeHost((url) => {
      if (url.endsWith('/api/v4/user')) return reply({ username: 'yoga', name: 'Yoga' });
      return reply(
        [
          { name: 'app', path_with_namespace: 'team/app', http_url_to_repo: 'https://git.example.com/team/app.git', ssh_url_to_repo: 'git@git.example.com:team/app.git', description: 'The app', visibility: 'private', last_activity_at: '2026-11-01T10:00:00Z' },
          { name: 'bad', path_with_namespace: 'team/bad', http_url_to_repo: 'file:///srv/bad.git' },
          { name: 'ext', path_with_namespace: 'team/ext', http_url_to_repo: 'https://git.example.com/team/ext.git', ssh_url_to_repo: '-oProxyCommand=x' },
        ],
        { headers: { 'x-next-page': '2' } },
      );
    });
    const hosted = createHosted({ enabled: true, fetchImpl: host.fetchImpl });
    hosted.accept(message('gitlab', 'https://git.example.com'));

    expect(await hosted.verify('gitlab:git.example.com')).toEqual({ id: 'gitlab:git.example.com', username: 'yoga', name: 'Yoga' });
    const result = await hosted.repos('gitlab:git.example.com', { search: 'ap p&x', page: 1 });
    expect(result.nextPage).toBe(2);
    expect(result.repos).toEqual([
      { name: 'app', fullName: 'team/app', description: 'The app', private: true, updatedAt: '2026-11-01T10:00:00Z', httpsUrl: 'https://git.example.com/team/app.git', sshUrl: 'git@git.example.com:team/app.git' },
      { name: 'ext', fullName: 'team/ext', description: '', private: false, updatedAt: '', httpsUrl: 'https://git.example.com/team/ext.git', sshUrl: null },
    ]);

    const listCall = host.calls.at(-1);
    expect(listCall.url).toBe('https://git.example.com/api/v4/projects?membership=true&simple=true&order_by=last_activity_at&per_page=50&page=1&search=ap%20p%26x');
    expect(listCall.options.redirect).toBe('manual');
    expect(listCall.options.headers['private-token']).toBe(TOKEN);
    for (const call of host.calls) expect(call.url).not.toContain('SECRET');
    expect(JSON.stringify(result)).not.toContain('SECRET');
  });

  it('turns every failure into a plain message without the token or the host answer', async () => {
    const cases = [
      ['repos', () => reply({ message: 'echo SECRET-TOKEN' }, { status: 401 }), 401, /did not accept the token/],
      ['repos', () => reply('forbidden', { status: 403 }), 401, /did not accept the token/],
      ['repos', () => reply('', { status: 302, headers: { location: 'https://evil.example/steal' } }), 502, /unexpected status/],
      ['repos', () => reply('oops', { status: 500 }), 502, /unexpected status/],
      ['repos', () => reply('<html>', { status: 200 }), 502, /did not answer with JSON/],
      ['repos', () => reply('{}', { status: 200, headers: { 'content-length': String(5 * 1024 * 1024) } }), 502, /too much data/],
      ['repos', () => reply({ not: 'a list' }), 502, /did not send a list/],
      ['verify', () => reply({}), 502, /did not say who/],
    ];
    for (const [method, handler, status, pattern] of cases) {
      const hosted = createHosted({ enabled: true, fetchImpl: fakeHost(handler).fetchImpl });
      hosted.accept(message('gitlab', 'https://git.example.com'));
      const error = await hosted[method]('gitlab:git.example.com').catch((e) => e);
      expect(error).toMatchObject({ status });
      expect(error.message).toMatch(pattern);
      expect(error.message).not.toMatch(/SECRET/);
    }
    const down = createHosted({ enabled: true, fetchImpl: async () => { throw new Error('connect ECONNREFUSED with SECRET'); } });
    down.accept(message('gitlab', 'https://git.example.com'));
    const error = await down.repos('gitlab:git.example.com').catch((e) => e);
    expect(error).toMatchObject({ status: 502 });
    expect(error.message).toBe('Could not reach git.example.com');
  });

  it('knows only the accounts it was given', async () => {
    const hosted = createHosted({ enabled: true, fetchImpl: async () => reply([]) });
    await expect(hosted.repos('gitlab:other.example.com')).rejects.toMatchObject({ status: 404 });
    await expect(hosted.verify(undefined)).rejects.toMatchObject({ status: 404 });
  });
});

describe('talking to GitHub', () => {
  it('lists repositories with a bearer token, filters the page and follows the next link', async () => {
    const host = fakeHost(() =>
      reply(
        [
          { name: 'legit', full_name: 'me/legit', clone_url: 'https://github.com/me/legit.git', ssh_url: 'git@github.com:me/legit.git', private: true, pushed_at: '2026-11-02T00:00:00Z', description: null },
          { name: 'other', full_name: 'me/other', clone_url: 'https://github.com/me/other.git', ssh_url: 'git@github.com:me/other.git', private: false },
        ],
        { headers: { link: '<https://api.github.com/user/repos?per_page=50&page=3>; rel="next", <https://api.github.com/user/repos?page=9>; rel="last"' } },
      ),
    );
    const hosted = createHosted({ enabled: true, fetchImpl: host.fetchImpl });
    hosted.accept(message('github', 'https://ignored.example', 'ghp_SECRET'));
    const result = await hosted.repos('github:api.github.com', { search: 'LEG', page: 2 });
    expect(result.repos.map((r) => r.fullName)).toEqual(['me/legit']);
    expect(result.repos[0]).toMatchObject({ private: true, description: '', sshUrl: 'git@github.com:me/legit.git' });
    expect(result.nextPage).toBe(3);
    expect(host.calls[0].url).toBe('https://api.github.com/user/repos?per_page=50&page=2&sort=pushed&affiliation=owner,collaborator,organization_member');
    expect(host.calls[0].options.headers.authorization).toBe('Bearer ghp_SECRET');
  });
});

describe('the routes', () => {
  let repo;
  let server;
  beforeEach(async () => {
    repo = makeRepo();
  });
  afterEach(() => server?.close());

  it('list accounts without tokens, verify, and refuse bad input', async () => {
    const host = fakeHost((url) => (url.endsWith('/user') ? reply({ login: 'me' }) : reply([])));
    server = await startServer(repo, { hostedEnabled: true, fetchImpl: host.fetchImpl });
    expect(await json(await server.get('/api/hosted/accounts'))).toEqual({ available: true, accounts: [] });
    expect((await server.get('/api/hosted/repos?account=github:api.github.com')).status).toBe(404);
    expect((await server.get('/api/hosted/repos')).status).toBe(400);
    expect((await server.get('/api/hosted/verify?account=a&account=b')).status).toBe(400);
  });

  it('are available but empty outside the desktop app, and need the session token', async () => {
    server = await startServer(repo);
    expect(await json(await server.get('/api/hosted/accounts'))).toEqual({ available: false, accounts: [] });
    expect((await server.get('/api/hosted/accounts', { token: null })).status).toBe(401);
  });
});
