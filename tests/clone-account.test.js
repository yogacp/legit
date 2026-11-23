import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync, chmodSync, mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs';
import https from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { accountId, accountOrigin } from '../server/hosted.js';
import { makeRepo, makeRoot, sh, startServer, waitFor } from './helpers.js';

const TOKEN = 'glpat-SECRET-TOKEN-1234567890';
const basic = (user, token) => `Basic ${Buffer.from(`${user}:${token}`).toString('base64')}`;

let dir;
let cert;
let key;
let bare;
const saved = {};
const servers = [];

// A git server that speaks the "dumb" protocol over https and wants a password, so a clone has to log in
async function gitHost({ accept = basic('oauth2', TOKEN), redirectTo = null } = {}) {
  const seen = [];
  const server = https.createServer({ cert, key }, (req, res) => {
    seen.push({ url: req.url, authorization: req.headers.authorization ?? null });
    if (redirectTo) {
      res.writeHead(302, { location: `https://${redirectTo()}${req.url}` });
      return res.end();
    }
    if (req.headers.authorization !== accept) {
      res.writeHead(401, { 'www-authenticate': 'Basic realm="git"' });
      return res.end('denied');
    }
    const path = new URL(req.url, 'https://x').pathname.replace(/^\/team\/app\.git\//, '');
    const file = join(bare, path);
    if (path.includes('..') || !existsSync(file) || !statSync(file).isFile()) {
      res.writeHead(404);
      return res.end();
    }
    res.writeHead(200);
    return res.end(readFileSync(file));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  servers.push(server);
  const { port } = server.address();
  return { port, authority: `127.0.0.1:${port}`, url: `https://127.0.0.1:${port}/team/app.git`, seen };
}

function account(server, host, token = TOKEN) {
  const url = `https://${host.authority}`;
  server.hosted.accept(JSON.stringify({ op: 'account', id: accountId('gitlab', accountOrigin('gitlab', url)), kind: 'gitlab', url, token }));
}

async function cloneAndWait(server, url, folder) {
  const res = await server.post('/api/clone', { url, folder });
  expect(res.status).toBe(200);
  return waitFor(async () => {
    const job = await (await server.get('/api/clone')).json();
    return job.status !== 'running' && job;
  });
}

describe.skipIf(process.platform === 'win32')('cloning with a connected hosted account', () => {
  let server;
  let helperLog;

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'legit-account-'));
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', join(dir, 'k.pem'), '-out', join(dir, 'c.pem'), '-days', '1', '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1'], { stdio: 'ignore' });
    cert = readFileSync(join(dir, 'c.pem'));
    key = readFileSync(join(dir, 'k.pem'));

    const source = makeRepo();
    const bareRoot = makeRoot();
    bare = join(bareRoot, 'origin.git');
    sh(bareRoot, 'clone', '-q', '--bare', source, bare);
    sh(bare, 'update-server-info');

    // A credential helper that only records that it was asked, so the real keychain is never touched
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
  });

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  afterEach(async () => {
    await server?.close();
    await Promise.all(servers.splice(0).map((s) => new Promise((resolve) => s.close(resolve))));
    writeFileSync(helperLog, '');
  });

  const helperCalls = () => readFileSync(helperLog, 'utf8').trim();

  it('clones a private repository with the account token and leaves the token nowhere', async () => {
    const root = makeRoot();
    const host = await gitHost();
    server = await startServer(null, { root, repoName: null, hostedEnabled: true });
    account(server, host);

    const job = await cloneAndWait(server, host.url, 'team/app');
    expect(job).toMatchObject({ status: 'done', error: null });
    expect(existsSync(join(root, 'team', 'app', 'a.txt'))).toBe(true);

    expect(host.seen.some((request) => request.authorization === basic('oauth2', TOKEN))).toBe(true);
    expect(JSON.stringify(job)).not.toContain('SECRET');
    const config = readFileSync(join(root, 'team', 'app', '.git', 'config'), 'utf8');
    expect(config).not.toContain('SECRET');
    expect(config).not.toContain('credential');
    // the helper of the user is neither asked nor given the token to keep
    expect(helperCalls()).toBe('');
  });

  it('fails cleanly with a wrong token and says what to check', async () => {
    const host = await gitHost();
    server = await startServer(null, { root: makeRoot(), repoName: null, hostedEnabled: true });
    account(server, host, 'glpat-WRONG-TOKEN');

    const job = await cloneAndWait(server, host.url, 'wrong');
    expect(job.status).toBe('failed');
    expect(job.error).toMatch(/read_repository/);
    expect(JSON.stringify(job)).not.toContain('WRONG');
    expect(helperCalls()).toBe('');
  });

  it('does not touch the login flow when no account matches and says how to connect one', async () => {
    const host = await gitHost();
    const other = await gitHost();
    server = await startServer(null, { root: makeRoot(), repoName: null, hostedEnabled: true });
    account(server, other);

    const job = await cloneAndWait(server, host.url, 'nomatch');
    expect(job.status).toBe('failed');
    expect(job.error).toMatch(/Connect your 127\.0\.0\.1 account in Remote/);
    expect(host.seen.every((request) => request.authorization === null)).toBe(true);
    expect(other.seen).toEqual([]);
    // the user's own helper was consulted as before
    expect(helperCalls()).toContain('get');
  });

  it('suggests saving a login when the server cannot hold accounts at all', async () => {
    const host = await gitHost();
    server = await startServer(null, { root: makeRoot(), repoName: null });
    const job = await cloneAndWait(server, host.url, 'noaccounts');
    expect(job.status).toBe('failed');
    expect(job.error).toMatch(/Save a login for 127\.0\.0\.1 in git/);
    expect(job.error).not.toMatch(/Connect your/);
  });

  it('never gives the token to another host a redirect leads to', async () => {
    const target = await gitHost();
    const origin = await gitHost({ redirectTo: () => target.authority });
    server = await startServer(null, { root: makeRoot(), repoName: null, hostedEnabled: true });
    account(server, origin);

    const job = await cloneAndWait(server, origin.url, 'redirect');
    expect(job.status).toBe('failed');
    expect(target.seen.every((request) => request.authorization === null)).toBe(true);
    expect(JSON.stringify(job)).not.toContain('SECRET');
  });

  it('removes the broker folder when the server stops', async () => {
    const host = await gitHost();
    server = await startServer(null, { root: makeRoot(), repoName: null, hostedEnabled: true });
    account(server, host);
    await cloneAndWait(server, host.url, 'cleanup');
    const before = readdirSync(tmpdir()).filter((name) => name.startsWith('legit-ap-')).length;
    await server.close();
    server = undefined;
    expect(readdirSync(tmpdir()).filter((name) => name.startsWith('legit-ap-')).length).toBeLessThan(before);
  });
});
