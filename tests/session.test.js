import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { PROJECT_DIR } from '../server/config.js';
import { findRunning, readSession, removeSession, sessionPath, writeSession } from '../server/session.js';
import { makeRoot } from './helpers.js';

describe('session file', () => {
  const dir = () => mkdtempSync(join(tmpdir(), 'lazygit-ui-session-'));

  it('writes a private file per port and reads it back', () => {
    const path = sessionPath(dir(), 5001);
    expect(path.endsWith(join('.lazygit-ui', 'session-5001.json'))).toBe(true);
    writeSession(path, { url: 'http://localhost:5001/?t=abc', token: 'abc', port: 5001 });
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(readSession(path)).toMatchObject({ token: 'abc', port: 5001 });
  });

  it('ignores missing, broken and incomplete files', () => {
    const base = dir();
    expect(readSession(join(base, 'nope.json'))).toBeNull();
    writeFileSync(join(base, 'broken.json'), '{nope');
    expect(readSession(join(base, 'broken.json'))).toBeNull();
    writeFileSync(join(base, 'partial.json'), JSON.stringify({ url: 'x' }));
    expect(readSession(join(base, 'partial.json'))).toBeNull();
  });

  it('only removes a file written with the same token', () => {
    const path = sessionPath(dir(), 5002);
    writeSession(path, { url: 'u', token: 'mine', port: 5002 });
    removeSession(path, 'someone-else');
    expect(existsSync(path)).toBe(true);
    removeSession(path, 'mine');
    expect(existsSync(path)).toBe(false);
  });

  it('does not trust a file whose server does not answer with that token', async () => {
    const path = sessionPath(dir(), 5003);
    writeSession(path, { url: 'u', token: 't', port: 5003 });
    expect(await findRunning(path, 5003, { timeoutMs: 500 })).toBeNull();
    expect(await findRunning(path, 5004, { timeoutMs: 500 })).toBeNull();
  });
});

function freePort() {
  return new Promise((resolve) => {
    const probe = net.createServer();
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

function startProcess(port, root) {
  const child = spawn(process.execPath, ['server/index.js'], {
    cwd: PROJECT_DIR,
    env: { ...process.env, PORT: String(port), LAZYGIT_UI_ROOT: root, LAZYGIT_UI_TOKEN: '', NO_COLOR: '1' },
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (d) => (stdout += d));
  child.stderr.on('data', (d) => (stderr += d));
  const exited = new Promise((resolve) => child.on('exit', (code) => resolve(code)));
  const output = () => ({ stdout, stderr });
  const waitFor = async (text, timeout = 10_000) => {
    const started = Date.now();
    while (!stdout.includes(text)) {
      if (Date.now() - started > timeout) throw new Error(`timed out waiting for "${text}": ${stdout} ${stderr}`);
      await new Promise((r) => setTimeout(r, 50));
    }
  };
  return { child, exited, output, waitFor };
}

describe('npm start when lazygit-ui is already running', () => {
  const children = [];
  beforeAll(() => {
    if (!existsSync(join(PROJECT_DIR, 'dist', 'index.html'))) throw new Error('Run "npm run build" before these tests');
  });
  afterEach(() => {
    for (const c of children.splice(0)) c.child.kill('SIGTERM');
  });

  it('prints a localhost link, and a second start shows the same link and exits 0', async () => {
    const port = await freePort();
    const root = makeRoot();
    const first = startProcess(port, root);
    children.push(first);
    await first.waitFor('lazygit-ui is running');
    const link = /http:\/\/localhost:\d+\/\?t=[\w-]+/.exec(first.output().stdout)?.[0];
    expect(link).toMatch(new RegExp(`^http://localhost:${port}/\\?t=`));
    expect(existsSync(sessionPath(PROJECT_DIR, port))).toBe(true);

    const second = startProcess(port, root);
    expect(await second.exited).toBe(0);
    expect(second.output().stdout).toContain('lazygit-ui is already running');
    expect(second.output().stdout).toContain(link);
    expect(existsSync(sessionPath(PROJECT_DIR, port))).toBe(true);

    first.child.kill('SIGTERM');
    await first.exited;
    expect(existsSync(sessionPath(PROJECT_DIR, port))).toBe(false);
  }, 30_000);

  it('reports another program on the port, even with a stale session file', async () => {
    const port = await freePort();
    const other = http.createServer((_, res) => res.end('not lazygit-ui'));
    await new Promise((resolve) => other.listen(port, '127.0.0.1', resolve));
    const path = sessionPath(PROJECT_DIR, port);
    writeSession(path, { url: `http://localhost:${port}/?t=stale`, token: 'stale-token-0000000', port });
    try {
      const run = startProcess(port, makeRoot());
      expect(await run.exited).toBe(1);
      expect(run.output().stderr).toContain(`port ${port} is already in use by another program`);
      expect(run.output().stdout).not.toContain('stale');
    } finally {
      rmSync(path, { force: true });
      await new Promise((resolve) => other.close(resolve));
    }
  }, 30_000);
});
