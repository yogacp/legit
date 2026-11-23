import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import https from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { accountId, accountOrigin } from '../server/hosted.js';

let dir;
let cert;
let key;
let backend;
let helperLog;
const saved = {};

export const TOKEN = 'glpat-RW-SECRET-TOKEN-1234567890';
export const READ_ONLY = 'glpat-RO-SECRET-TOKEN-0987654321';
export const WRONG = 'glpat-WRONG-SECRET-TOKEN-000111222';
export const basic = (token) => `Basic ${Buffer.from(`oauth2:${token}`).toString('base64')}`;

// A git server over https that runs git http-backend behind Basic auth. A read-only token may fetch but not push.
export async function gitHost(bare, { redirectTo = null, tokens = { [TOKEN]: 'rw', [READ_ONLY]: 'ro' } } = {}) {
  const seen = [];
  const server = https.createServer({ cert, key }, (req, res) => {
    seen.push({ url: req.url, authorization: req.headers.authorization ?? null });
    if (redirectTo) {
      res.writeHead(302, { location: `https://${redirectTo()}${req.url}` });
      return res.end();
    }
    const access = Object.entries(tokens).find(([token]) => req.headers.authorization === basic(token))?.[1];
    if (!access) {
      res.writeHead(401, { 'www-authenticate': 'Basic realm="git"' });
      return res.end('denied');
    }
    if (access === 'ro' && req.url.includes('git-receive-pack')) {
      res.writeHead(403);
      return res.end('read only');
    }
    const url = new URL(req.url, 'https://x');
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      const child = spawn(backend, [], {
        env: {
          PATH: process.env.PATH,
          GIT_PROJECT_ROOT: bare.root,
          GIT_HTTP_EXPORT_ALL: '1',
          GIT_CONFIG_GLOBAL: '/dev/null',
          GIT_CONFIG_SYSTEM: '/dev/null',
          REQUEST_METHOD: req.method,
          PATH_INFO: url.pathname,
          QUERY_STRING: url.search.slice(1),
          CONTENT_TYPE: req.headers['content-type'] ?? '',
          CONTENT_LENGTH: String(body.length),
          REMOTE_USER: 'oauth2',
          REMOTE_ADDR: '127.0.0.1',
          ...(req.headers['content-encoding'] ? { HTTP_CONTENT_ENCODING: req.headers['content-encoding'] } : {}),
          ...(req.headers['git-protocol'] ? { HTTP_GIT_PROTOCOL: req.headers['git-protocol'] } : {}),
        },
        stdio: ['pipe', 'pipe', 'ignore'],
      });
      const out = [];
      child.stdout.on('data', (chunk) => out.push(chunk));
      child.stdin.on('error', () => {});
      child.stdin.end(body);
      child.on('close', () => {
        const output = Buffer.concat(out);
        const end = output.indexOf('\r\n\r\n');
        const head = output.subarray(0, end).toString('utf8').split('\r\n');
        const headers = {};
        let status = 200;
        for (const line of head) {
          const [name, ...rest] = line.split(': ');
          if (name.toLowerCase() === 'status') status = Number.parseInt(rest.join(': '), 10);
          else headers[name] = rest.join(': ');
        }
        res.writeHead(status, headers);
        res.end(output.subarray(end + 4));
      });
    });
    return undefined;
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    port,
    authority: `127.0.0.1:${port}`,
    url: `https://127.0.0.1:${port}/team/app.git`,
    seen,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

export function connect(server, host, token = TOKEN) {
  const url = `https://${host.authority}`;
  server.hosted.accept(JSON.stringify({ op: 'account', id: accountId('gitlab', accountOrigin('gitlab', url)), kind: 'gitlab', url, token }));
}

export const authorized = (host) => host.seen.filter((request) => request.authorization !== null);

// beforeAll: a self-signed certificate for 127.0.0.1, and a credential helper that only records that it was asked, in a
// throwaway global git config, so the real keychain is never touched
export function setupGitHttp() {
  dir = mkdtempSync(join(tmpdir(), 'legit-githttp-'));
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', join(dir, 'k.pem'), '-out', join(dir, 'c.pem'), '-days', '1', '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1'], { stdio: 'ignore' });
  cert = readFileSync(join(dir, 'c.pem'));
  key = readFileSync(join(dir, 'k.pem'));
  backend = join(execFileSync('git', ['--exec-path'], { encoding: 'utf8' }).trim(), 'git-http-backend');

  helperLog = join(dir, 'helper.log');
  writeFileSync(helperLog, '');
  const helper = join(dir, 'helper.sh');
  writeFileSync(helper, `#!/bin/sh\necho "$1" >> '${helperLog}'\n`);
  chmodSync(helper, 0o700);
  const config = join(dir, 'gitconfig');
  writeFileSync(config, `[credential]\n\thelper = ${helper}\n`);
  for (const name of ['GIT_SSL_CAINFO', 'GIT_CONFIG_GLOBAL', 'GIT_CONFIG_SYSTEM']) saved[name] = process.env[name];
  process.env.GIT_SSL_CAINFO = join(dir, 'c.pem');
  process.env.GIT_CONFIG_GLOBAL = config;
  process.env.GIT_CONFIG_SYSTEM = '/dev/null';
}

export function teardownGitHttp() {
  for (const [name, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  rmSync(dir, { recursive: true, force: true });
}

export const helperCalls = () => readFileSync(helperLog, 'utf8').trim();
export const resetHelperLog = () => writeFileSync(helperLog, '');
