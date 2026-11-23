import { execFileSync, spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { makeRoot, startServer, waitFor } from './helpers.js';
import { makeHome, SSHD, sshWrapper, startSshd } from './helpers-sshd.js';

// An ssh-agent of its own with nothing in it, so the user's real agent is never involved
async function emptyAgent() {
  const dir = mkdtempSync(join(tmpdir(), 'legit-agent-'));
  const socket = join(dir, 'agent.sock');
  const child = spawn('ssh-agent', ['-D', '-a', socket], { stdio: 'ignore' });
  await waitFor(() => existsSync(socket), { timeout: 5000 });
  return { socket, stop: () => (child.kill('SIGTERM'), rmSync(dir, { recursive: true, force: true })) };
}

describe.skipIf(!SSHD)('cloning over ssh from a local sshd', () => {
  const saved = {};
  let sshd;
  let agent;
  let home;
  let server;
  let wrapperDir;

  beforeAll(async () => {
    sshd = await startSshd();
    agent = await emptyAgent();
    home = makeHome();
    mkdirSync(join(home, '.ssh'), { mode: 0o700 });
    copyFileSync(sshd.userKey, join(home, '.ssh', 'id_ed25519'));
    copyFileSync(`${sshd.userKey}.pub`, join(home, '.ssh', 'id_ed25519.pub'));
    execFileSync('chmod', ['600', join(home, '.ssh', 'id_ed25519')]);
    wrapperDir = sshWrapper(home);
    for (const name of ['PATH', 'HOME', 'SSH_AUTH_SOCK']) saved[name] = process.env[name];
    process.env.PATH = `${wrapperDir}:${process.env.PATH}`;
    process.env.HOME = home;
    process.env.SSH_AUTH_SOCK = agent.socket;
  });

  afterAll(() => {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    sshd?.stop();
    agent?.stop();
    for (const dir of [home, wrapperDir, sshd?.dir]) if (dir) rmSync(dir, { recursive: true, force: true });
  });

  afterEach(async () => {
    await server?.close();
    server = undefined;
  });

  async function clone(folder) {
    const res = await server.post('/api/clone', { url: sshd.cloneUrl, folder });
    expect(res.status).toBe(200);
    return waitFor(async () => {
      const job = await (await server.get('/api/clone')).json();
      return job.status !== 'running' && job;
    }, { timeout: 30_000 });
  }

  it('fails on an unknown host with the reason and a pointer to Trust a host, then on the key once the host is trusted', async () => {
    server = await startServer(null, { root: makeRoot(), repoName: null, home, canOpen: true });

    const unknown = await clone('first');
    expect(unknown.status).toBe('failed');
    expect(unknown.error).toContain('Host key verification failed');
    expect(unknown.error).toContain('Trust 127.0.0.1 first');

    const { scanId } = await (await server.post('/api/ssh/hosts/scan', { host: '127.0.0.1', port: sshd.port })).json();
    expect((await server.post('/api/ssh/hosts/trust', { scanId, confirm: true })).status).toBe(200);

    const refused = await clone('second');
    expect(refused.status).toBe('failed');
    expect(refused.error).toContain('Permission denied (publickey');
    expect(refused.error).toContain('ssh-agent');
    expect(refused.error).not.toContain('Host key verification failed');
  });
});
