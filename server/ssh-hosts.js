import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { FINGERPRINT_LINE, runSsh } from './ssh-run.js';
import { HttpError } from './validate.js';

const HOST = /^[A-Za-z0-9]([A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$/;
const KEY_TYPES = { 'ssh-ed25519': 'ED25519', 'ecdsa-sha2-nistp256': 'ECDSA', 'ecdsa-sha2-nistp384': 'ECDSA', 'ecdsa-sha2-nistp521': 'ECDSA', 'ssh-rsa': 'RSA' };
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;
const MAX_KEYS = 5;
const MAX_SCANS = 5;
const SCAN_TTL_MS = 5 * 60_000;
const SCAN_TIMEOUT_S = 10;
const META_URL = 'https://api.github.com/meta';
const META_TIMEOUT_MS = 10_000;
const META_MAX_BYTES = 256 * 1024;

const hostField = (host, port) => (port === 22 ? host : `[${host}]:${port}`);

// What GitHub publishes about its own host keys, over https. null when it cannot be read or does not look as expected.
async function publishedGithub(fetchImpl) {
  try {
    const response = await fetchImpl(META_URL, { headers: { accept: 'application/json', 'user-agent': 'Legit' }, redirect: 'manual', signal: AbortSignal.timeout(META_TIMEOUT_MS) });
    if (response.status !== 200) return null;
    const text = await response.text();
    if (text.length > META_MAX_BYTES) return null;
    const published = JSON.parse(text)?.ssh_key_fingerprints;
    const result = {};
    for (const kind of ['RSA', 'ECDSA', 'ED25519']) {
      const value = published?.[`SHA256_${kind}`];
      if (typeof value !== 'string' || !/^[A-Za-z0-9+/]{43}$/.test(value)) return null;
      result[kind] = `SHA256:${value}`;
    }
    return result;
  } catch {
    return null;
  }
}

// null when GitHub's own list cannot be had; otherwise whether every scanned key is one GitHub publishes
export async function verifyAgainstGithub(keys, fetchImpl) {
  const published = fetchImpl ? await publishedGithub(fetchImpl) : null;
  return published ? { source: 'api.github.com', matches: keys.every((k) => published[KEY_TYPES[k.type]] === k.fingerprint) } : null;
}

export function sshHostRoutes({ home, canOpen = false, fetchImpl = globalThis.fetch, log = () => {}, scanTtlMs = SCAN_TTL_MS, verify = null }) {
  const verifyHost = verify ?? (async (host, port, keys) => (host === 'github.com' && port === 22 ? verifyAgainstGithub(keys, fetchImpl) : null));
  const dir = join(home, '.ssh');
  const knownHosts = join(dir, 'known_hosts');
  const scans = new Map();
  let busy = false;

  const requireLocal = () => {
    if (!canOpen) throw new HttpError(403, 'Trusting a host can only be done when Legit runs on your own computer');
  };

  // The (type, key) pairs already recorded for a host in known_hosts
  async function recorded(host, port) {
    if (!existsSync(knownHosts)) return [];
    const found = await runSsh('ssh-keygen', ['-F', hostField(host, port), '-f', knownHosts]);
    if (found.code !== 0) return [];
    return found.stdout
      .split('\n')
      .filter((line) => line !== '' && !line.startsWith('#'))
      .map((line) => line.split(' '))
      .filter((fields) => fields.length >= 3 && Object.hasOwn(KEY_TYPES, fields[1]))
      .map((fields) => ({ type: fields[1], key: fields[2] }));
  }

  const conflictsWith = (existing, keys) => keys.some((k) => existing.some((e) => e.type === k.type && e.key !== k.key));
  const hasAll = (existing, keys) => keys.every((k) => existing.some((e) => e.type === k.type && e.key === k.key));

  function forget() {
    const now = Date.now();
    for (const [id, scan] of scans) if (scan.expires < now) scans.delete(id);
    while (scans.size >= MAX_SCANS) scans.delete(scans.keys().next().value);
  }

  return {
    'POST /api/ssh/hosts/scan': async ({ body }) => {
      requireLocal();
      const host = typeof body.host === 'string' ? body.host.trim().toLowerCase() : '';
      const port = body.port === undefined ? 22 : body.port;
      if (!HOST.test(host)) throw new HttpError(400, 'Enter a host name such as gitlab.com');
      if (!Number.isInteger(port) || port < 1 || port > 65535) throw new HttpError(400, 'The port must be a number from 1 to 65535');
      if (busy) throw new HttpError(409, 'A host is already being scanned');
      busy = true;
      try {
        const scanned = await runSsh('ssh-keyscan', ['-T', String(SCAN_TIMEOUT_S), '-p', String(port), '-t', 'ed25519,ecdsa,rsa', '--', host], { timeout: (SCAN_TIMEOUT_S + 5) * 1000 });
        const keys = [];
        for (const line of scanned.stdout.split('\n')) {
          const fields = line.trim().split(' ');
          if (fields.length !== 3 || line.startsWith('#') || !Object.hasOwn(KEY_TYPES, fields[1]) || !BASE64.test(fields[2]) || fields[2].length > 2048) continue;
          if (!keys.some((k) => k.type === fields[1])) keys.push({ type: fields[1], key: fields[2] });
          if (keys.length >= MAX_KEYS) break;
        }
        if (keys.length === 0) throw new HttpError(502, `Could not read the host keys of ${host}${port === 22 ? '' : `:${port}`}. Check the name and that it accepts SSH connections.`);

        const printed = await runSsh('ssh-keygen', ['-lf', '-'], { input: keys.map((k) => `${hostField(host, port)} ${k.type} ${k.key}\n`).join('') });
        const fingerprints = printed.stdout.trim().split('\n').map((line) => FINGERPRINT_LINE.exec(line));
        if (printed.code !== 0 || fingerprints.length !== keys.length || fingerprints.some((m) => m === null)) throw new HttpError(502, 'The host keys could not be read');
        keys.forEach((k, i) => {
          k.fingerprint = fingerprints[i][2];
        });

        const existing = await recorded(host, port);
        const conflict = conflictsWith(existing, keys);
        const verified = await verifyHost(host, port, keys);

        forget();
        const scanId = randomBytes(16).toString('hex');
        scans.set(scanId, { host, port, keys, verified, expires: Date.now() + scanTtlMs });
        log({ level: 'info', event: 'ssh_host_scanned', host, port, key_types: keys.map((k) => KEY_TYPES[k.type]), verified: verified?.matches ?? null, conflict });
        return {
          scanId,
          host,
          port,
          alreadyTrusted: !conflict && hasAll(existing, keys),
          conflict,
          verified,
          keys: keys.map((k) => ({ type: KEY_TYPES[k.type], fingerprint: k.fingerprint })),
        };
      } finally {
        busy = false;
      }
    },

    'POST /api/ssh/hosts/trust': async ({ body }) => {
      requireLocal();
      if (body.confirm !== true) throw new HttpError(400, 'This action requires confirm: true');
      const scan = typeof body.scanId === 'string' ? scans.get(body.scanId) : undefined;
      if (scan) scans.delete(body.scanId);
      if (!scan || scan.expires < Date.now()) throw new HttpError(404, 'That scan has expired. Scan the host again.');
      if (scan.verified?.matches === false) {
        throw new HttpError(409, `The keys ${scan.host} presented do not match the fingerprints it publishes. Nothing was trusted. Do not continue on this network.`);
      }
      const existing = await recorded(scan.host, scan.port);
      if (conflictsWith(existing, scan.keys)) {
        throw new HttpError(409, `${scan.host} is already recorded with a different host key. Legit never replaces it: this can mean the host was reinstalled or that someone is intercepting the connection. Check with the host's administrator.`);
      }
      const missing = scan.keys.filter((k) => !existing.some((e) => e.type === k.type && e.key === k.key));
      if (missing.length > 0) {
        mkdirSync(dir, { recursive: true, mode: 0o700 });
        if (existsSync(knownHosts) && !statSync(knownHosts).isFile()) throw new HttpError(409, 'known_hosts is not a regular file');
        const current = existsSync(knownHosts) ? readFileSync(knownHosts) : Buffer.alloc(0);
        const separator = current.length > 0 && current.at(-1) !== 0x0a ? '\n' : '';
        appendFileSync(knownHosts, `${separator}${missing.map((k) => `${hostField(scan.host, scan.port)} ${k.type} ${k.key}\n`).join('')}`, { mode: 0o600 });
      }
      log({ level: 'info', event: 'ssh_host_trusted', host: scan.host, port: scan.port, key_types: missing.map((k) => KEY_TYPES[k.type]) });
      return { host: scan.host, port: scan.port, added: missing.length };
    },
  };
}
