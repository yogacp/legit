import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.js';

export const TOKEN = 'test-token-0123456789abcdef';

export function sh(cwd, ...args) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
  });
}

export function makeRepo({ commit = true } = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'lazygit-ui-')));
  sh(dir, 'init', '-q', '-b', 'main');
  sh(dir, 'config', 'user.name', 'Test User');
  sh(dir, 'config', 'user.email', 'test@example.com');
  sh(dir, 'config', 'commit.gpgsign', 'false');
  if (commit) {
    writeFileSync(join(dir, 'a.txt'), 'one\n');
    sh(dir, 'add', '.');
    sh(dir, 'commit', '-q', '-m', 'initial');
  }
  return dir;
}

export function write(dir, name, content) {
  const full = join(dir, name);
  mkdirSync(join(full, '..'), { recursive: true });
  writeFileSync(full, content);
}

export async function startServer(repo) {
  const hosts = new Set();
  const dist = mkdtempSync(join(tmpdir(), 'lazygit-ui-dist-'));
  writeFileSync(join(dist, 'index.html'), '<!doctype html><title>t</title>');
  mkdirSync(join(dist, 'assets'));
  writeFileSync(join(dist, 'assets', 'app.js'), 'export {}');
  const server = createApp({ repo, token: TOKEN, hosts, distDir: dist, log: () => {} });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  hosts.add(`127.0.0.1:${port}`);
  const base = `http://127.0.0.1:${port}`;

  const call = (method, path, { body, headers = {}, token = TOKEN } = {}) =>
    fetch(base + path, {
      method,
      headers: {
        ...(token ? { 'x-lazygit-token': token } : {}),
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
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}
