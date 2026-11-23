import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createAskpass } from '../server/askpass.js';
import { agentPolicy, sshKeysRoutes } from '../server/ssh-keys.js';
import { SSHD, startSshd } from './helpers-sshd.js';
import { sshAddShim, sshWrapperWithKey } from './helpers-ssh-extra.js';
import { makeRoot, startServer, waitFor } from './helpers.js';

const PASS = 'agent-pass-phrase-77';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

describe('adding a key to ssh-agent', () => {
  let server;
  let home;
  let agent;
  let logs;
  let saved;
  const cleanup = [];
  const closers = [];

  async function startAgent() {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'legit-agent-')));
    const sock = join(dir, 'a.sock');
    const child = spawn('ssh-agent', ['-D', '-a', sock], { stdio: 'ignore' });
    for (let i = 0; i < 100 && !existsSync(sock); i += 1) await sleep(50);
    return { dir, sock, stop: () => child.kill('SIGTERM') };
  }

  function makeKey(name, passphrase = '') {
    mkdirSync(join(home, '.ssh'), { recursive: true, mode: 0o700 });
    execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', passphrase, '-C', name, '-f', join(home, '.ssh', name)], { stdio: 'ignore' });
  }

  async function start() {
    logs = [];
    server = await startServer(null, { root: makeRoot(), repoName: null, home, canOpen: true, log: (entry) => logs.push(entry) });
    return server;
  }

  const keys = async () => (await (await server.get('/api/ssh/keys')).json()).keys;
  const inAgent = async (name) => (await keys()).find((k) => k.name === name).inAgent;
  const add = (body) => server.post('/api/ssh/agent', body);

  beforeEach(async () => {
    saved = { sock: process.env.SSH_AUTH_SOCK, path: process.env.PATH, home: process.env.HOME };
    home = realpathSync(mkdtempSync(join(tmpdir(), 'legit-ssh-home-')));
    agent = await startAgent();
    process.env.SSH_AUTH_SOCK = agent.sock;
  });

  afterEach(async () => {
    await server?.close();
    server = undefined;
    agent.stop();
    for (const [name, value] of [['SSH_AUTH_SOCK', saved.sock], ['PATH', saved.path]]) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    for (const close of closers.splice(0)) close();
    for (const dir of [home, agent.dir, ...cleanup.splice(0)]) rmSync(dir, { recursive: true, force: true });
  });

  it('shows whether the agent is reachable and which listed keys it holds, then loads an unencrypted key', async () => {
    makeKey('id_ed25519_plain');
    await start();
    const listing = await (await server.get('/api/ssh/keys')).json();
    expect(listing.agent).toBe('available');
    expect(listing.keychainSupported).toBe(process.platform === 'darwin');
    expect(listing.keys.map((k) => [k.name, k.inAgent])).toEqual([['id_ed25519_plain', false]]);

    const res = await add({ name: 'id_ed25519_plain' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ name: 'id_ed25519_plain', inAgent: true });
    expect(await inAgent('id_ed25519_plain')).toBe(true);
    expect((await add({ name: 'id_ed25519_plain' })).status).toBe(200);
    expect(logs.find((entry) => entry.event === 'ssh_agent_add')).toMatchObject({ name: 'id_ed25519_plain', keychain: false, outcome: 'added' });
  });

  it('loads an encrypted key with the right passphrase and nothing with a wrong or missing one', async () => {
    makeKey('id_ed25519_locked', PASS);
    await start();
    for (const body of [{ name: 'id_ed25519_locked', passphrase: 'not-the-passphrase' }, { name: 'id_ed25519_locked' }]) {
      const res = await add(body);
      expect(res.status).toBe(400);
      expect(JSON.stringify(await res.json())).not.toMatch(/passphrase for|ssh-add:|Bad passphrase/i);
      expect(await inAgent('id_ed25519_locked')).toBe(false);
    }
    expect(logs.filter((entry) => entry.event === 'ssh_agent_add').map((entry) => entry.outcome)).toEqual(['refused', 'refused']);

    const ok = await add({ name: 'id_ed25519_locked', passphrase: PASS });
    expect(ok.status).toBe(200);
    expect(JSON.stringify(await ok.json())).not.toContain(PASS);
    expect(JSON.stringify(logs)).not.toContain(PASS);
    expect(await inAgent('id_ed25519_locked')).toBe(true);
  });

  it('still succeeds when a passphrase is given for a key that has none', async () => {
    makeKey('id_ed25519_plain');
    await start();
    expect((await add({ name: 'id_ed25519_plain', passphrase: 'unused-phrase' })).status).toBe(200);
  });

  it('says the agent is unavailable when there is none or the socket is dead, and starts nothing', async () => {
    makeKey('id_ed25519_plain');
    await start();
    delete process.env.SSH_AUTH_SOCK;
    expect((await (await server.get('/api/ssh/keys')).json()).agent).toBe('unavailable');
    const res = await add({ name: 'id_ed25519_plain' });
    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatch(/No ssh-agent is running/);

    process.env.SSH_AUTH_SOCK = join(agent.dir, 'dead.sock');
    expect((await (await server.get('/api/ssh/keys')).json()).agent).toBe('unavailable');
    expect((await add({ name: 'id_ed25519_plain' })).status).toBe(409);
    expect(existsSync(join(agent.dir, 'dead.sock'))).toBe(false);
  });

  it('only accepts a key named in the listing', async () => {
    makeKey('id_ed25519_plain');
    makeKey('id_ed25519_gone');
    rmSync(join(home, '.ssh', 'id_ed25519_gone'));
    await start();
    for (const name of ['id_missing', '../id_ed25519_plain', '/etc/passwd', 'a/b', 'id_ed25519_plain/../id_ed25519_plain', 'id_ed25519_plain.pub', '..']) {
      expect((await add({ name })).status, name).toBe(404);
    }
    for (const name of [5, null, ['id_ed25519_plain'], '']) expect((await add({ name })).status, String(name)).toBe(400);
    expect((await add({})).status).toBe(400);
    expect((await add({ name: 'id_ed25519_gone' })).status).toBe(409);
    expect(await inAgent('id_ed25519_plain')).toBe(false);
  });

  it('refuses bad passphrases and keychain values', async () => {
    makeKey('id_ed25519_plain');
    await start();
    for (const body of [{ passphrase: 'x'.repeat(257) }, { passphrase: 'bad\nline' }, { passphrase: ['abcdef'] }, { keychain: 'yes' }, { keychain: 1 }]) {
      expect((await add({ name: 'id_ed25519_plain', ...body })).status, JSON.stringify(body)).toBe(400);
    }
    expect(await inAgent('id_ed25519_plain')).toBe(false);
  });

  it('adds one key at a time', async () => {
    makeKey('id_ed25519_locked', PASS);
    await start();
    const results = await Promise.all([add({ name: 'id_ed25519_locked', passphrase: PASS }), add({ name: 'id_ed25519_locked', passphrase: PASS })]);
    expect(results.map((res) => res.status).sort()).toEqual([200, 409]);
  });

  it('requires the token', async () => {
    await start();
    expect((await server.call('POST', '/api/ssh/agent', { body: { name: 'id_x' }, token: null })).status).toBe(401);
  });

  it('is not available when the server is not on the user\'s own computer', async () => {
    makeKey('id_ed25519_plain');
    await server?.close();
    server = await startServer(null, { root: makeRoot(), repoName: null, home, canOpen: false });
    expect((await add({ name: 'id_ed25519_plain' })).status).toBe(403);
    expect(await (await server.get('/api/ssh/keys')).json()).toEqual({ available: false, keys: [] });
  });

  it('keeps the passphrase out of ssh-add\'s arguments and environment', async () => {
    makeKey('id_ed25519_locked', PASS);
    const shim = sshAddShim();
    cleanup.push(shim.dir);
    process.env.PATH = `${shim.dir}:${process.env.PATH}`;
    await start();
    expect((await add({ name: 'id_ed25519_locked', passphrase: PASS })).status).toBe(200);
    const args = readFileSync(shim.args, 'utf8');
    const env = readFileSync(shim.env, 'utf8');
    expect(args).toContain(join(home, '.ssh', 'id_ed25519_locked'));
    expect(args).not.toContain(PASS);
    expect(env).not.toContain(PASS);
    expect(env).toContain('SSH_ASKPASS_REQUIRE=force');
    expect(env).toContain('LEGIT_ASKPASS_NONCE=');
  });

  describe('the macOS keychain option', () => {
    const routesFor = (platform) => {
      const askpass = createAskpass();
      closers.push(() => askpass.close());
      return sshKeysRoutes({ home, canOpen: true, askpass, platform });
    };

    it('is refused where there is no keychain', async () => {
      makeKey('id_ed25519_plain');
      await expect(routesFor('linux')['POST /api/ssh/agent']({ body: { name: 'id_ed25519_plain', keychain: true } })).rejects.toMatchObject({ status: 400 });
    });

    // The flag is only checked on its way to ssh-add (recorded by a stand-in); the real keychain is never used by the tests
    it('is passed to ssh-add on macOS, and only when asked for', async () => {
      makeKey('id_ed25519_plain');
      const shim = sshAddShim('record-only');
      cleanup.push(shim.dir);
      process.env.PATH = `${shim.dir}:${process.env.PATH}`;
      const routes = routesFor('darwin');
      await routes['POST /api/ssh/agent']({ body: { name: 'id_ed25519_plain', keychain: true } });
      expect(readFileSync(shim.args, 'utf8').split('\n')).toContain('--apple-use-keychain');
      writeFileSync(shim.args, '');
      await routes['POST /api/ssh/agent']({ body: { name: 'id_ed25519_plain' } });
      expect(readFileSync(shim.args, 'utf8')).not.toContain('--apple-use-keychain');
      expect((await routes['GET /api/ssh/keys']()).keychainSupported).toBe(true);
    });
  });

  it.skipIf(!SSHD)(`clones over ssh only after the key is in the agent (needs sshd${SSHD ? '' : ': none found on this system'})`, async () => {
    const sshd = await startSshd();
    cleanup.push(sshd.dir);
    try {
      mkdirSync(join(home, '.ssh'), { recursive: true, mode: 0o700 });
      for (const [from, to] of [[sshd.userKey, 'id_ed25519'], [`${sshd.userKey}.pub`, 'id_ed25519.pub']]) copyFileSync(from, join(home, '.ssh', to));
      chmodSync(join(home, '.ssh', 'id_ed25519'), 0o600);
      const scanned = execFileSync('ssh-keyscan', ['-p', String(sshd.port), '-t', 'ed25519', '127.0.0.1'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
      writeFileSync(join(home, '.ssh', 'known_hosts'), scanned.split('\n').filter((line) => line && !line.startsWith('#')).join('\n') + '\n');
      const wrapper = sshWrapperWithKey(home);
      cleanup.push(wrapper);
      process.env.PATH = `${wrapper}:${process.env.PATH}`;
      await start();

      const clone = async (folder) => {
        expect((await server.post('/api/clone', { url: sshd.cloneUrl, folder })).status).toBe(200);
        return waitFor(async () => {
          const job = await (await server.get('/api/clone')).json();
          return job.status !== 'running' && job;
        });
      };

      const before = await clone('before');
      expect(before.status).toBe('failed');
      expect(before.error).toMatch(/Permission denied \(publickey/);

      expect((await add({ name: 'id_ed25519', passphrase: sshd.passphrase })).status).toBe(200);
      const after = await clone('after');
      expect(after).toMatchObject({ status: 'done', error: null });
    } finally {
      sshd.stop();
    }
  });
});

describe('the ssh-add passphrase question', () => {
  const path = '/home/me/.ssh/id_ed25519';
  const prompt = `Enter passphrase for ${path}: `;

  it('answers the question for that file once, with or without quotes around the path', () => {
    const answer = agentPolicy('s3cret-phrase', path);
    expect(answer(prompt)).toEqual({ value: 's3cret-phrase' });
    expect(answer(prompt)).toEqual({ refuse: 'limit' });
    expect(answer(`Enter passphrase for "${path}": `)).toEqual({ refuse: 'limit' });
    expect(agentPolicy('s3cret-phrase', path)(`Enter passphrase for "${path}": `)).toEqual({ value: 's3cret-phrase' });
  });

  it.each([
    'Enter passphrase for /home/me/.ssh/other_key: ',
    'Enter passphrase for /home/me/.ssh/id_ed25519/../x: ',
    `Enter passphrase for ${'/home/me/.ssh/id_ed25519'} (empty for no passphrase): `,
    'Enter same passphrase again: ',
    "Password for 'https://git.example.com': ",
    'Enter passphrase: ',
    '',
  ])('refuses %j', (text) => {
    expect(agentPolicy('s3cret-phrase', path)(text)).toMatchObject({ refuse: expect.any(String) });
  });
});
