import { execFileSync, spawn } from 'node:child_process';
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
  const dir = () => mkdtempSync(join(tmpdir(), 'legit-session-'));

  it('writes a private file per port and reads it back', () => {
    const path = sessionPath(dir(), 5001);
    expect(path.endsWith(join('.legit', 'session-5001.json'))).toBe(true);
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

function startProcess(port, root, extraEnv = {}) {
  const child = spawn(process.execPath, ['server/index.js'], {
    cwd: PROJECT_DIR,
    env: { ...process.env, PORT: String(port), LEGIT_ROOT: root, LEGIT_TOKEN: '', NO_COLOR: '1', ...extraEnv },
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

describe('npm start when Legit is already running', () => {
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
    await first.waitFor('Legit is running');
    const link = /http:\/\/localhost:\d+\/\?t=[\w-]+/.exec(first.output().stdout)?.[0];
    expect(link).toMatch(new RegExp(`^http://localhost:${port}/\\?t=`));
    expect(existsSync(sessionPath(PROJECT_DIR, port))).toBe(true);

    const second = startProcess(port, root);
    expect(await second.exited).toBe(0);
    expect(second.output().stdout).toContain('Legit is already running');
    expect(second.output().stdout).toContain(link);
    expect(existsSync(sessionPath(PROJECT_DIR, port))).toBe(true);

    first.child.kill('SIGTERM');
    await first.exited;
    expect(existsSync(sessionPath(PROJECT_DIR, port))).toBe(false);
  }, 30_000);

  it('reports another program on the port, even with a stale session file', async () => {
    const port = await freePort();
    const other = http.createServer((_, res) => res.end('not legit'));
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

describe('running inside the desktop app', () => {
  const children = [];
  afterEach(() => {
    for (const c of children.splice(0)) c.child.kill('SIGTERM');
  });

  it('keeps .env and the session file in LEGIT_DATA_DIR, creating the folder', async () => {
    const dataDir = join(mkdtempSync(join(tmpdir(), 'legit-data-')), 'nested', 'app');
    const out = execFileSync(process.execPath, ['--input-type=module', '-e', "const c = await import('./server/config.js'); console.log(JSON.stringify([c.ENV_FILE, c.DATA_DIR]))"], {
      cwd: PROJECT_DIR,
      encoding: 'utf8',
      env: { ...process.env, LEGIT_DATA_DIR: dataDir },
    });
    expect(JSON.parse(out)).toEqual([join(dataDir, '.env'), dataDir]);

    const port = await freePort();
    const run = startProcess(port, makeRoot(), { LEGIT_DATA_DIR: dataDir });
    children.push(run);
    await run.waitFor('Legit is running');
    expect(existsSync(join(dataDir, '.legit', `session-${port}.json`))).toBe(true);
    expect(existsSync(sessionPath(PROJECT_DIR, port))).toBe(false);
  }, 30_000);

  it('uses the project folder when LEGIT_DATA_DIR is not set', () => {
    const env = { ...process.env };
    delete env.LEGIT_DATA_DIR;
    const out = execFileSync(process.execPath, ['--input-type=module', '-e', "const c = await import('./server/config.js'); console.log(c.ENV_FILE)"], { cwd: PROJECT_DIR, encoding: 'utf8', env });
    expect(out.trim()).toBe(join(PROJECT_DIR, '.env'));
  });

  it('stops cleanly when the app closes its stdin, and only when asked to', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'legit-data-'));
    const port = await freePort();
    const run = startProcess(port, makeRoot(), { LEGIT_DATA_DIR: dataDir, LEGIT_EXIT_WITH_STDIN: '1' });
    children.push(run);
    await run.waitFor('Legit is running');
    run.child.stdin.end();
    expect(await run.exited).toBe(0);
    expect(existsSync(join(dataDir, '.legit', `session-${port}.json`))).toBe(false);

    const other = startProcess(await freePort(), makeRoot(), { LEGIT_DATA_DIR: dataDir });
    children.push(other);
    await other.waitFor('Legit is running');
    other.child.stdin.end();
    const stillRunning = await Promise.race([other.exited.then(() => false), new Promise((r) => setTimeout(() => r(true), 1500))]);
    expect(stillRunning).toBe(true);
  }, 30_000);
});
