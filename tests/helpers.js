import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { createApp } from '../server/app.js';

export const TOKEN = 'test-token-0123456789abcdef';
const GLOBAL_ROUTES = new Set(['/api/meta', '/api/repos', '/api/doctor', '/api/clone', '/api/clone/cancel']);

export function sh(cwd, ...args) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
  });
}

export function makeRoot() {
  return realpathSync(mkdtempSync(join(tmpdir(), 'lazygit-ui-root-')));
}

export function makeRepo({ commit = true, root = makeRoot(), name = 'demo', identity = true } = {}) {
  const dir = join(root, name);
  mkdirSync(dir, { recursive: true });
  sh(dir, 'init', '-q', '-b', 'main');
  if (identity) {
    sh(dir, 'config', 'user.name', 'Test User');
    sh(dir, 'config', 'user.email', 'test@example.com');
  }
  sh(dir, 'config', 'commit.gpgsign', 'false');
  if (commit) {
    writeFileSync(join(dir, 'a.txt'), 'one\n');
    sh(dir, 'add', '.');
    sh(dir, '-c', 'user.name=Test User', '-c', 'user.email=test@example.com', 'commit', '-q', '-m', 'initial');
  }
  return dir;
}

export function write(dir, name, content) {
  const full = join(dir, name);
  mkdirSync(join(full, '..'), { recursive: true });
  writeFileSync(full, content);
}

export async function startServer(repoOrRoot, { root, repoName, unconfigured = false, ...options } = {}) {
  const workspaceRoot = unconfigured ? null : (root ?? dirname(repoOrRoot));
  const repo = repoName === undefined ? basename(repoOrRoot) : repoName;
  const hosts = new Set();
  const dist = mkdtempSync(join(tmpdir(), 'lazygit-ui-dist-'));
  writeFileSync(join(dist, 'index.html'), '<!doctype html><title>t</title>');
  mkdirSync(join(dist, 'assets'));
  writeFileSync(join(dist, 'assets', 'app.js'), 'export {}');
  const server = createApp({ root: workspaceRoot, token: TOKEN, hosts, distDir: dist, log: () => {}, ...options });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  hosts.add(`127.0.0.1:${port}`);
  const base = `http://127.0.0.1:${port}`;

  const withRepo = (path) => {
    const url = new URL(path, base);
    if (repo !== null && !GLOBAL_ROUTES.has(url.pathname) && url.pathname.startsWith('/api/') && !url.searchParams.has('repo')) {
      url.searchParams.set('repo', repo);
    }
    return `${url.pathname}${url.search}`;
  };

  const call = (method, path, { body, headers = {}, token = TOKEN } = {}) =>
    fetch(base + withRepo(path), {
      method,
      headers: {
        ...(token ? { 'x-legit-token': token } : {}),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  return {
    base,
    port,
    call,
    get: (path, options) => call('GET', path, options),
    post: (path, body, options) => call('POST', path, { body, ...options }),
    hosted: server.hosted,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

// Accepts connections and never answers, so a clone hangs in the TLS handshake on every OS
export async function hangingServer() {
  const sockets = new Set();
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => {});
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    url: (name = 'slow') => `https://127.0.0.1:${server.address().port}/team/${name}.git`,
    close: () =>
      new Promise((resolve) => {
        for (const socket of sockets) socket.destroy();
        server.close(resolve);
      }),
  };
}

export async function waitFor(check, { timeout = 15_000, interval = 50 } = {}) {
  const started = Date.now();
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() - started > timeout) throw new Error('waitFor timed out');
    await new Promise((resolve) => setTimeout(resolve, interval));
  }
}
