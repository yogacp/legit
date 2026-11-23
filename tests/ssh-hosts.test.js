import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { sshHostRoutes, verifyAgainstGithub } from '../server/ssh-hosts.js';
import { makeRoot, startServer } from './helpers.js';
import { makeHome as newHome, SSHD, startSshd } from './helpers-sshd.js';

const homes = [];
const makeHome = () => {
  const home = newHome();
  homes.push(home);
  return home;
};

// Also for the blocks that run after the main one has finished
afterAll(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

const fingerprintOf = (file) => execFileSync('ssh-keygen', ['-lf', file], { encoding: 'utf8' }).split(' ')[1];
const publicKeyOf = (file) => readFileSync(`${file}.pub`, 'utf8').trim().split(' ');

describe.skipIf(!SSHD)('trusting a host (needs a local sshd)', () => {
  let sshd;
  let server;
  let home;
  let logs;

  beforeAll(async () => {
    sshd = await startSshd();
  });
  afterAll(() => {
    for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
    sshd?.stop();
    if (sshd?.dir) rmSync(sshd.dir, { recursive: true, force: true });
  });
  afterEach(async () => {
    await server?.close();
    server = undefined;
  });

  async function start(options = {}) {
    home = makeHome();
    logs = [];
    server = await startServer(null, { root: makeRoot(), repoName: null, home, canOpen: true, log: (entry) => logs.push(entry), ...options });
    return server;
  }
  const scan = (body) => server.post('/api/ssh/hosts/scan', body);
  const trust = (body) => server.post('/api/ssh/hosts/trust', body);
  const known = () => join(home, '.ssh', 'known_hosts');
  const field = () => `[127.0.0.1]:${sshd.port}`;
  const target = () => ({ host: '127.0.0.1', port: sshd.port });
  const lookup = () => execFileSync('ssh-keygen', ['-F', field(), '-f', known()], { encoding: 'utf8' });

  it('scans the host key, shows its fingerprint and writes nothing yet', async () => {
    await start();
    const res = await scan(target());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({ host: '127.0.0.1', port: sshd.port, alreadyTrusted: false, conflict: false, verified: null });
    expect(body.keys).toEqual([{ type: 'ED25519', fingerprint: fingerprintOf(`${sshd.hostKey}.pub`) }]);
    expect(typeof body.scanId).toBe('string');
    expect(existsSync(join(home, '.ssh'))).toBe(false);
    expect(logs.find((entry) => entry.event === 'ssh_host_scanned')).toMatchObject({ host: '127.0.0.1', conflict: false });
  });

  it('trusts exactly the scanned key, appends it with the right modes and recognises it afterwards', async () => {
    await start();
    const { scanId } = await (await scan(target())).json();
    const res = await trust({ scanId, confirm: true });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ host: '127.0.0.1', port: sshd.port, added: 1 });

    const [type, key] = publicKeyOf(sshd.hostKey);
    expect(readFileSync(known(), 'utf8')).toBe(`${field()} ${type} ${key}\n`);
    expect(statSync(known()).mode & 0o777).toBe(0o600);
    expect(statSync(join(home, '.ssh')).mode & 0o777).toBe(0o700);
    expect(lookup()).toContain(key);
    expect(logs.find((entry) => entry.event === 'ssh_host_trusted')).toMatchObject({ host: '127.0.0.1', port: sshd.port, key_types: ['ED25519'] });

    const again = await (await scan(target())).json();
    expect(again).toMatchObject({ alreadyTrusted: true, conflict: false });
    const second = await (await trust({ scanId: again.scanId, confirm: true })).json();
    expect(second.added).toBe(0);
    expect(readFileSync(known(), 'utf8').split('\n').filter(Boolean)).toHaveLength(1);
  });

  it('keeps existing lines untouched and starts on a new line when the file has no final newline', async () => {
    await start();
    mkdirSync(join(home, '.ssh'), { mode: 0o700 });
    const existing = 'example.org ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIEXISTING';
    writeFileSync(known(), existing);
    const { scanId } = await (await scan(target())).json();
    expect((await trust({ scanId, confirm: true })).status).toBe(200);
    const [type, key] = publicKeyOf(sshd.hostKey);
    expect(readFileSync(known(), 'utf8')).toBe(`${existing}\n${field()} ${type} ${key}\n`);
  });

  it('never replaces a different key already recorded for the host', async () => {
    await start();
    mkdirSync(join(home, '.ssh'), { mode: 0o700 });
    const other = join(home, 'other');
    execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', other]);
    const [type, key] = publicKeyOf(other);
    writeFileSync(known(), `${field()} ${type} ${key}\n`);
    chmodSync(known(), 0o600);
    const before = readFileSync(known());

    const found = await (await scan(target())).json();
    expect(found).toMatchObject({ conflict: true, alreadyTrusted: false });
    const res = await trust({ scanId: found.scanId, confirm: true });
    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatch(/different host key/);
    expect(readFileSync(known()).equals(before)).toBe(true);
  });

  it('refuses when the recorded key changed between the scan and the confirmation', async () => {
    await start();
    const { scanId } = await (await scan(target())).json();
    mkdirSync(join(home, '.ssh'), { mode: 0o700 });
    const other = join(home, 'other');
    execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', other]);
    const [type, key] = publicKeyOf(other);
    writeFileSync(known(), `${field()} ${type} ${key}\n`);
    const before = readFileSync(known());
    expect((await trust({ scanId, confirm: true })).status).toBe(409);
    expect(readFileSync(known()).equals(before)).toBe(true);
  });

  it('needs confirm: true, and a scan that exists, is fresh and is used once', async () => {
    await start();
    const { scanId } = await (await scan(target())).json();
    expect((await trust({ scanId })).status).toBe(400);
    expect((await trust({ scanId, confirm: 'yes' })).status).toBe(400);
    expect(existsSync(known())).toBe(false);
    expect((await trust({ scanId: 'f'.repeat(32), confirm: true })).status).toBe(404);
    expect((await trust({ scanId: { toString: 1 }, confirm: true })).status).toBe(404);
    expect((await trust({ scanId, confirm: true })).status).toBe(200);
    expect((await trust({ scanId, confirm: true })).status).toBe(404);
  });

  it.each([
    ['an option as the host', { host: '-oProxyCommand=touch', port: 22 }],
    ['a space in the host', { host: 'git lab.com' }],
    ['a semicolon in the host', { host: 'a.com;ls' }],
    ['an empty host', { host: '' }],
    ['no host', {}],
    ['a host that is not text', { host: ['gitlab.com'] }],
    ['a leading dot', { host: '.gitlab.com' }],
    ['a user in the host', { host: 'root@gitlab.com' }],
    ['port 0', { host: 'gitlab.com', port: 0 }],
    ['port 65536', { host: 'gitlab.com', port: 65536 }],
    ['a fractional port', { host: 'gitlab.com', port: 22.5 }],
    ['a port in text', { host: 'gitlab.com', port: '22' }],
    ['a negative port', { host: 'gitlab.com', port: -1 }],
  ])('refuses %s without starting anything', async (_what, body) => {
    await start();
    const res = await scan(body);
    expect(res.status).toBe(400);
    expect(logs.some((entry) => entry.event === 'ssh_host_scanned')).toBe(false);
  });

  it('lowercases the host name', async () => {
    await start();
    const body = await (await scan({ host: '127.0.0.1', port: sshd.port })).json();
    expect(body.host).toBe('127.0.0.1');
    const named = await scan({ host: 'LOCALHOST', port: sshd.port });
    if (named.status === 200) expect((await named.json()).host).toBe('localhost');
    else expect(named.status).toBe(502);
  });

  it('says plainly when the host cannot be read, without echoing raw output', async () => {
    await start();
    const res = await scan({ host: '127.0.0.1', port: 1 });
    expect(res.status).toBe(502);
    const { error } = await res.json();
    expect(error).toMatch(/Could not read the host keys of 127\.0\.0\.1:1/);
    expect(error).not.toMatch(/refused|ssh-keyscan|#/);
  });

  it('only works on the user\'s own computer and with the token', async () => {
    await start({ canOpen: false });
    expect((await scan(target())).status).toBe(403);
    expect((await trust({ scanId: 'x', confirm: true })).status).toBe(403);
    expect(existsSync(join(home, '.ssh'))).toBe(false);
    expect((await server.call('POST', '/api/ssh/hosts/scan', { body: target(), token: null })).status).toBe(401);
    expect((await server.call('POST', '/api/ssh/hosts/trust', { body: { scanId: 'x', confirm: true }, token: null })).status).toBe(401);
  });

  describe('scan bookkeeping, called directly', () => {
    const routes = (options = {}) => {
      home = makeHome();
      return sshHostRoutes({ home, canOpen: true, ...options });
    };
    const direct = (r, name, body) => r[`POST /api/ssh/hosts/${name}`]({ body });

    it('lets a scan expire', async () => {
      const r = routes({ scanTtlMs: 30 });
      const { scanId } = await direct(r, 'scan', target());
      await new Promise((resolve) => setTimeout(resolve, 80));
      await expect(direct(r, 'trust', { scanId, confirm: true })).rejects.toMatchObject({ status: 404 });
    });

    it('keeps at most five scans, dropping the oldest', async () => {
      const r = routes();
      const ids = [];
      for (let i = 0; i < 7; i += 1) ids.push((await direct(r, 'scan', target())).scanId);
      await expect(direct(r, 'trust', { scanId: ids[0], confirm: true })).rejects.toMatchObject({ status: 404 });
      await expect(direct(r, 'trust', { scanId: ids[1], confirm: true })).rejects.toMatchObject({ status: 404 });
      expect((await direct(r, 'trust', { scanId: ids[6], confirm: true })).added).toBe(1);
      expect((await direct(r, 'trust', { scanId: ids[2], confirm: true })).added).toBe(0);
    });

    it('refuses to trust keys that contradict the fingerprints the host publishes', async () => {
      const r = routes({ verify: async () => ({ source: 'api.github.com', matches: false }) });
      const found = await direct(r, 'scan', target());
      expect(found.verified).toEqual({ source: 'api.github.com', matches: false });
      await expect(direct(r, 'trust', { scanId: found.scanId, confirm: true })).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/do not match the fingerprints it publishes/) });
      expect(existsSync(join(home, '.ssh', 'known_hosts'))).toBe(false);
    });

    it('trusts keys that match the published fingerprints', async () => {
      const r = routes({ verify: async () => ({ source: 'api.github.com', matches: true }) });
      const found = await direct(r, 'scan', target());
      expect((await direct(r, 'trust', { scanId: found.scanId, confirm: true })).added).toBe(1);
    });

    it('asks GitHub only for github.com on port 22', async () => {
      const calls = [];
      const r = routes({ fetchImpl: async (url) => (calls.push(url), new Response('{}', { status: 500 })) });
      await direct(r, 'scan', target());
      expect(calls).toEqual([]);
    });
  });
});

describe('checking keys against what GitHub publishes', () => {
  const published = { SHA256_RSA: 'uNiVztksCsDhcc0u9e8BujQXVUpKZIDTMczCvj3tD2s', SHA256_ECDSA: 'p2QAMXNIC1TJYWeIOttrVc98/R1BUFWu3/LiyKgUfQM', SHA256_ED25519: '+DiY3wvvV6TuJJhbpZisF/zLDA0zPMSvHdkr4UvCOqU' };
  const body = (value) => async () => new Response(JSON.stringify(value), { status: 200 });
  const ed = { type: 'ssh-ed25519', fingerprint: `SHA256:${published.SHA256_ED25519}` };
  const rsa = { type: 'ssh-rsa', fingerprint: `SHA256:${published.SHA256_RSA}` };

  it('matches when every scanned key is a published one', async () => {
    expect(await verifyAgainstGithub([ed, rsa], body({ ssh_key_fingerprints: published }))).toEqual({ source: 'api.github.com', matches: true });
  });

  it('reports a mismatch for one wrong key and for a key of another type', async () => {
    expect(await verifyAgainstGithub([ed, { type: 'ssh-ed25519', fingerprint: 'SHA256:forged' }], body({ ssh_key_fingerprints: published }))).toMatchObject({ matches: false });
    expect(await verifyAgainstGithub([{ type: 'ssh-ed25519', fingerprint: `SHA256:${published.SHA256_RSA}` }], body({ ssh_key_fingerprints: published }))).toMatchObject({ matches: false });
  });

  it.each([
    ['a wrong shape', body({ ssh_key_fingerprints: { SHA256_RSA: 'x' } })],
    ['no fingerprints', body({})],
    ['text that is not JSON', async () => new Response('<html>', { status: 200 })],
    ['a fingerprint that is not 43 characters', body({ ssh_key_fingerprints: { ...published, SHA256_RSA: 'short' } })],
    ['a failing request', async () => Promise.reject(new Error('offline'))],
    ['a non-200 answer', async () => new Response('{}', { status: 403 })],
    ['a redirect', async () => new Response(null, { status: 302, headers: { location: 'https://evil.example' } })],
    ['an oversize answer', async () => new Response(`{"x":"${'a'.repeat(300_000)}"}`, { status: 200 })],
  ])('gives no verdict for %s', async (_what, fetchImpl) => {
    expect(await verifyAgainstGithub([ed], fetchImpl)).toBe(null);
  });

  it('gives no verdict without a way to ask', async () => {
    expect(await verifyAgainstGithub([ed], null)).toBe(null);
  });

  it('asks only over https for the meta document, without following redirects', async () => {
    let seen;
    await verifyAgainstGithub([ed], async (url, options) => ((seen = { url, redirect: options.redirect }), new Response('{}', { status: 200 })));
    expect(seen).toEqual({ url: 'https://api.github.com/meta', redirect: 'manual' });
  });
});

describe('listing', () => {
  it('leaves no stray files in the home folder after a refused scan', async () => {
    const home = makeHome();
    const r = sshHostRoutes({ home, canOpen: true });
    await expect(r['POST /api/ssh/hosts/scan']({ body: { host: '-x' } })).rejects.toMatchObject({ status: 400 });
    expect(readdirSync(home)).toEqual([]);
  });
});
