import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { checkRequest, tokenMatches } from '../server/security.js';
import { HttpError, safeBranchName, safeHash, safePath, safeStash } from '../server/validate.js';
import { makeRepo, startServer, TOKEN } from './helpers.js';

describe('input validation', () => {
  it.each(['../etc/passwd', 'a/../../b', '/etc/passwd', ':(glob)**', '', 'a\0b'])('rejects path %j', (value) => {
    expect(() => safePath(value)).toThrow(HttpError);
  });

  it('accepts ordinary and dash-leading paths (they always follow --)', () => {
    expect(safePath('src/a.js')).toBe('src/a.js');
    expect(safePath('-weird.txt')).toBe('-weird.txt');
  });

  it.each(['--upload-pack=x', 'zzzz', 'abc', 'HEAD', 'abc123; rm'])('rejects hash %j', (value) => {
    expect(() => safeHash(value)).toThrow(HttpError);
  });

  it('accepts a hash and a stash ref, rejects others', () => {
    expect(safeHash('abcdef1')).toBe('abcdef1');
    expect(safeStash('stash@{3}')).toBe('stash@{3}');
    expect(() => safeStash('stash@{0}; ls')).toThrow(HttpError);
    expect(() => safeStash('HEAD')).toThrow(HttpError);
  });

  it('rejects branch names that look like options', () => {
    expect(() => safeBranchName('--detach')).toThrow(HttpError);
    expect(() => safeBranchName(['a'])).toThrow(HttpError);
  });
});

describe('checkRequest', () => {
  const hosts = new Set(['127.0.0.1:4317']);
  const base = { method: 'GET', pathname: '/api/status' };
  const ctx = { token: TOKEN, hosts };
  const goodHeaders = { host: '127.0.0.1:4317', 'x-lazygit-token': TOKEN };

  it('allows a valid request', () => {
    expect(checkRequest({ ...base, headers: goodHeaders }, ctx)).toBeNull();
  });

  it('rejects an unknown Host (DNS rebinding)', () => {
    expect(checkRequest({ ...base, headers: { ...goodHeaders, host: 'evil.test:4317' } }, ctx)?.status).toBe(421);
  });

  it('rejects a missing, wrong or empty token', () => {
    expect(checkRequest({ ...base, headers: { host: '127.0.0.1:4317' } }, ctx)?.status).toBe(401);
    expect(checkRequest({ ...base, headers: { ...goodHeaders, 'x-lazygit-token': 'nope' } }, ctx)?.status).toBe(401);
    expect(checkRequest({ ...base, headers: { ...goodHeaders, 'x-lazygit-token': '' } }, ctx)?.status).toBe(401);
  });

  it('rejects a foreign Origin even with a valid token', () => {
    expect(checkRequest({ ...base, headers: { ...goodHeaders, origin: 'https://evil.test' } }, ctx)?.status).toBe(403);
    expect(checkRequest({ ...base, headers: { ...goodHeaders, origin: 'not a url' } }, ctx)?.status).toBe(403);
  });

  it('requires a JSON content type on writes', () => {
    const post = { method: 'POST', pathname: '/api/stage' };
    expect(checkRequest({ ...post, headers: { ...goodHeaders, 'content-type': 'text/plain' } }, ctx)?.status).toBe(415);
    expect(checkRequest({ ...post, headers: goodHeaders }, ctx)?.status).toBe(415);
    expect(checkRequest({ ...post, headers: { ...goodHeaders, 'content-type': 'application/json; charset=utf-8' } }, ctx)).toBeNull();
  });

  it('compares tokens in constant time without throwing on length mismatch', () => {
    expect(tokenMatches('short', TOKEN)).toBe(false);
    expect(tokenMatches(undefined, TOKEN)).toBe(false);
    expect(tokenMatches(TOKEN, TOKEN)).toBe(true);
  });
});

describe('http surface', () => {
  let server;
  beforeAll(async () => {
    server = await startServer(makeRepo());
  });
  afterAll(() => server.close());

  it('serves the app shell without a token and sets security headers', async () => {
    const res = await fetch(`${server.base}/`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-security-policy')).toContain("default-src 'none'");
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('x-frame-options')).toBe('DENY');
    expect(res.headers.get('x-request-id')).toBeTruthy();
  });

  it('refuses API calls without a token and includes a request id', async () => {
    const res = await server.get('/api/status', { token: null });
    expect(res.status).toBe(401);
    expect((await res.json()).requestId).toBeTruthy();
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('refuses a rebinding Host header', async () => {
    // fetch() ignores a Host override, so send the raw request with node:http
    const status = await new Promise((resolve, reject) => {
      const req = http.request(
        { host: '127.0.0.1', port: server.port, path: '/api/status', headers: { host: 'evil.test', 'x-lazygit-token': TOKEN } },
        (res) => {
          res.resume();
          resolve(res.statusCode);
        },
      );
      req.on('error', reject);
      req.end();
    });
    expect(status).toBe(421);
  });

  it('returns 404 for unknown routes and 405 for the wrong method', async () => {
    expect((await server.get('/api/nope')).status).toBe(404);
    expect((await server.post('/api/status', {})).status).toBe(405);
  });

  it('blocks static path traversal', async () => {
    const res = await fetch(`${server.base}/%2e%2e/%2e%2e/etc/passwd`);
    expect([400, 404]).toContain(res.status);
  });

  it('rejects a repeated scalar query parameter', async () => {
    const res = await server.get('/api/diff?path=a.txt&path=b.txt&area=staged');
    expect(res.status).toBe(400);
  });

  it('rejects an oversized body and bad JSON', async () => {
    const big = await server.call('POST', '/api/commit', { body: { message: 'x'.repeat(1024 * 1024 + 10) } });
    expect(big.status).toBe(413);
    const bad = await fetch(`${server.base}/api/commit`, {
      method: 'POST',
      headers: { 'x-lazygit-token': TOKEN, 'content-type': 'application/json' },
      body: '{nope',
    });
    expect(bad.status).toBe(400);
  });
});
