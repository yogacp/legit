import { execFileSync } from 'node:child_process';
import { rmSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { passphrasePolicy } from '../server/ssh-keys.js';
import { makeRoot, startServer } from './helpers.js';

const keygen = (...args) => execFileSync('ssh-keygen', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const unlocksWithoutPassphrase = (file) => {
  try {
    keygen('-y', '-P', '', '-f', file);
    return true;
  } catch {
    return false;
  }
};

describe('ssh keys', () => {
  let server;
  let home;
  let logs;
  let opened;

  afterEach(async () => {
    await server?.close();
    server = undefined;
    if (home) rmSync(home, { recursive: true, force: true });
  });

  async function start(options = {}) {
    home = realpathSync(mkdtempSync(join(tmpdir(), 'legit-ssh-home-')));
    logs = [];
    opened = [];
    server = await startServer(null, { root: makeRoot(), repoName: null, home, canOpen: true, opener: async (kind, target) => opened.push([kind, target]), log: (entry) => logs.push(entry), hostedEnabled: true, ...options });
    return server;
  }
  const make = (body) => server.post('/api/ssh/keys', body);
  const dir = () => join(home, '.ssh');

  it('creates an ed25519 key with a private file only its owner can read', async () => {
    await start();
    const res = await make({ type: 'ed25519', name: 'id_ed25519_work', comment: 'me@work' });
    expect(res.status).toBe(200);
    const { key, passphrase } = await res.json();
    expect(passphrase).toBe(false);
    expect(key).toMatchObject({ name: 'id_ed25519_work', type: 'ed25519', bits: 256, comment: 'me@work', hasPrivate: true });
    expect(key.publicKey).toBe(readFileSync(join(dir(), 'id_ed25519_work.pub'), 'utf8').trim());
    expect(key.publicKey.startsWith('ssh-ed25519 ')).toBe(true);
    expect(key.fingerprint).toBe(keygen('-l', '-f', join(dir(), 'id_ed25519_work.pub')).split(' ')[1]);
    expect(statSync(join(dir(), 'id_ed25519_work')).mode & 0o777).toBe(0o600);
    expect(statSync(dir()).mode & 0o777).toBe(0o700);
    expect(unlocksWithoutPassphrase(join(dir(), 'id_ed25519_work'))).toBe(true);
    expect(logs.find((entry) => entry.event === 'ssh_key_generated')).toMatchObject({ name: 'id_ed25519_work', type: 'ed25519', passphrase: false });
  });

  it('creates an RSA key of 4096 bits', async () => {
    await start();
    const { key } = await (await make({ type: 'rsa', name: 'id_rsa_work' })).json();
    expect(key).toMatchObject({ type: 'rsa', bits: 4096 });
    expect(key.publicKey.startsWith('ssh-rsa ')).toBe(true);
  });

  it.skipIf(process.platform === 'win32')('protects the key with a passphrase that never shows up in the answer, the log or the process', async () => {
    await start();
    const secret = 'correct horse battery';
    const res = await make({ type: 'ed25519', name: 'id_ed25519_locked', passphrase: secret });
    expect(res.status).toBe(200);
    const text = JSON.stringify(await res.json());
    expect(text).not.toContain(secret);
    expect(JSON.stringify(logs)).not.toContain(secret);
    expect(unlocksWithoutPassphrase(join(dir(), 'id_ed25519_locked'))).toBe(false);
    expect(keygen('-y', '-P', secret, '-f', join(dir(), 'id_ed25519_locked')).startsWith('ssh-ed25519 ')).toBe(true);
    expect(logs.find((entry) => entry.event === 'ssh_key_generated')).toMatchObject({ passphrase: true });
  });

  it('never replaces an existing key, public or private', async () => {
    await start();
    mkdirSync(dir(), { recursive: true, mode: 0o700 });
    writeFileSync(join(dir(), 'id_ed25519'), 'PRIVATE-SENTINEL');
    writeFileSync(join(dir(), 'id_rsa.pub'), 'PUBLIC-SENTINEL');
    for (const [type, name] of [['ed25519', 'id_ed25519'], ['rsa', 'id_rsa']]) {
      const res = await make({ type, name });
      expect(res.status).toBe(409);
      expect((await res.json()).error).toMatch(/already exists/);
    }
    expect(readFileSync(join(dir(), 'id_ed25519'), 'utf8')).toBe('PRIVATE-SENTINEL');
    expect(readFileSync(join(dir(), 'id_rsa.pub'), 'utf8')).toBe('PUBLIC-SENTINEL');
    expect(readdirSync(dir()).sort()).toEqual(['id_ed25519', 'id_rsa.pub']);
  });

  it.each([
    ['a path in the name', { type: 'ed25519', name: '../id_x' }],
    ['a space in the name', { type: 'ed25519', name: 'id_ed25519 x' }],
    ['an empty name', { type: 'ed25519', name: '' }],
    ['a name without the id_ prefix', { type: 'ed25519', name: 'mykey' }],
    ['capitals in the name', { type: 'ed25519', name: 'id_Work' }],
    ['a name that is only the prefix', { type: 'ed25519', name: 'id_' }],
    ['a name that is too long', { type: 'ed25519', name: `id_${'a'.repeat(80)}` }],
    ['a name that is not text', { type: 'ed25519', name: 5 }],
    ['an unknown type', { type: 'dsa', name: 'id_x' }],
    ['a size instead of a type', { type: '1024', name: 'id_x' }],
    ['a line break in the comment', { type: 'ed25519', name: 'id_x', comment: 'a\nb' }],
    ['a comment that looks like an option', { type: 'ed25519', name: 'id_x', comment: '-oProxyCommand=x' }],
    ['a comment that is too long', { type: 'ed25519', name: 'id_x', comment: 'a'.repeat(101) }],
    ['a passphrase that is too short', { type: 'ed25519', name: 'id_x', passphrase: 'abc' }],
    ['a passphrase with a line break', { type: 'ed25519', name: 'id_x', passphrase: 'abcde\nfgh' }],
    ['a passphrase that is not text', { type: 'ed25519', name: 'id_x', passphrase: ['abcdef'] }],
  ])('refuses %s and creates nothing', async (_what, body) => {
    await start();
    const res = await make(body);
    expect(res.status).toBe(400);
    expect(readdirSync(home)).toEqual([]);
  });

  it('lists only public keys and never any private key content', async () => {
    await start();
    await make({ type: 'ed25519', name: 'id_ed25519_one' });
    mkdirSync(dir(), { recursive: true });
    writeFileSync(join(dir(), 'broken.pub'), 'not a key\n');
    writeFileSync(join(dir(), 'huge.pub'), `ssh-ed25519 ${'A'.repeat(20_000)}\n`);
    writeFileSync(join(dir(), 'id_ed25519_one-cert.pub'), readFileSync(join(dir(), 'id_ed25519_one.pub')));
    symlinkSync('/etc/hosts', join(dir(), 'link.pub'));
    writeFileSync(join(dir(), 'config'), 'Host *\n');

    const body = await (await server.get('/api/ssh/keys')).json();
    expect(body.available).toBe(true);
    expect(body.keys.map((key) => key.name)).toEqual(['id_ed25519_one']);
    expect(JSON.stringify(body)).not.toContain('PRIVATE KEY');
    expect(JSON.stringify(body)).not.toContain(readFileSync(join(dir(), 'id_ed25519_one'), 'utf8').split('\n')[1]);
  });

  it('suggests a free name when the usual one is taken', async () => {
    await start();
    expect((await (await server.get('/api/ssh/keys')).json()).suggested).toEqual({ ed25519: 'id_ed25519', rsa: 'id_rsa' });
    await make({ type: 'ed25519', name: 'id_ed25519' });
    expect((await (await server.get('/api/ssh/keys')).json()).suggested.ed25519).toBe('id_ed25519_2');
  });

  it('does nothing when the server is not on the user\'s own computer', async () => {
    await start({ canOpen: false, opener: null });
    mkdirSync(dir(), { recursive: true });
    writeFileSync(join(dir(), 'id_x.pub'), 'ssh-ed25519 AAAA test\n');
    expect(await (await server.get('/api/ssh/keys')).json()).toEqual({ available: false, keys: [] });
    expect((await make({ type: 'ed25519', name: 'id_new' })).status).toBe(403);
    expect((await server.post('/api/ssh/open-host', { host: 'github' })).status).toBe(403);
    expect(readdirSync(dir())).toEqual(['id_x.pub']);
  });

  it('creates one key at a time', async () => {
    await start();
    const results = await Promise.all([make({ type: 'rsa', name: 'id_rsa_a' }), make({ type: 'rsa', name: 'id_rsa_b' })]);
    expect(results.map((res) => res.status).sort()).toEqual([200, 409]);
  });

  it('requires the token like every other route', async () => {
    await start();
    expect((await server.call('GET', '/api/ssh/keys', { token: null })).status).toBe(401);
    expect((await server.call('POST', '/api/ssh/keys', { body: { type: 'ed25519', name: 'id_x' }, token: null })).status).toBe(401);
  });

  it('opens the page where a key is added, only for GitHub, GitLab or a connected GitLab account', async () => {
    await start();
    expect((await server.post('/api/ssh/open-host', { host: 'github' })).status).toBe(200);
    expect((await server.post('/api/ssh/open-host', { host: 'gitlab' })).status).toBe(200);
    server.hosted.accept(JSON.stringify({ op: 'account', id: 'gitlab:git.example.com', kind: 'gitlab', url: 'https://git.example.com', token: 'glpat-x' }));
    expect((await server.post('/api/ssh/open-host', { host: 'gitlab', account: 'gitlab:git.example.com' })).status).toBe(200);
    expect(opened).toEqual([
      ['url', 'https://github.com/settings/keys'],
      ['url', 'https://gitlab.com/-/user_settings/ssh_keys'],
      ['url', 'https://git.example.com/-/user_settings/ssh_keys'],
    ]);
    expect((await server.post('/api/ssh/open-host', { host: 'gitlab', account: 'gitlab:evil.example' })).status).toBe(404);
    expect((await server.post('/api/ssh/open-host', { host: 'https://evil.example' })).status).toBe(400);
    expect((await server.post('/api/ssh/open-host', { host: 'gitlab', account: { id: 'x' } })).status).toBe(404);
    expect(opened).toHaveLength(3);
  });
});

describe('passphrase questions', () => {
  const path = '/home/me/.ssh/id_ed25519_x';
  it('answers only ssh-keygen\'s own two questions, once each, for the file being created', () => {
    const answer = passphrasePolicy('s3cret-phrase', path);
    expect(answer(`Enter passphrase for "${path}" (empty for no passphrase): `)).toEqual({ value: 's3cret-phrase' });
    expect(answer('Enter same passphrase again: ')).toEqual({ value: 's3cret-phrase' });
    expect(answer('Enter same passphrase again: ')).toEqual({ refuse: 'limit' });
    expect(answer(`Enter passphrase for "${path}" (empty for no passphrase): `)).toEqual({ refuse: 'limit' });
  });

  it.each([
    'Enter passphrase for "/home/me/.ssh/other_key" (empty for no passphrase): ',
    "Password for 'https://git.example.com': ",
    'Enter passphrase for key: ',
    '',
  ])('refuses %j', (prompt) => {
    expect(passphrasePolicy('s3cret-phrase', path)(prompt)).toMatchObject({ refuse: expect.any(String) });
  });
});
