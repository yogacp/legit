import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

export const PROJECT_DIR = resolve(import.meta.dirname, '..');
// The desktop app runs from a read-only bundle and keeps .env and session files in the user's app data folder
export const DATA_DIR = process.env.LEGIT_DATA_DIR ? resolve(process.env.LEGIT_DATA_DIR) : PROJECT_DIR;
export const ENV_FILE = join(DATA_DIR, '.env');
const CONFIGURABLE_PROTOCOLS = new Set(['https', 'ssh', 'http']);
const MIN_TOKEN_LENGTH = 16;

// Settings are LEGIT_*; the LAZYGIT_UI_* names from before the rename are still read
export const LEGACY_PREFIX = 'LAZYGIT_UI_';
export function setting(env, name) {
  const value = env[`LEGIT_${name}`];
  return value !== undefined && value !== '' ? value : env[`${LEGACY_PREFIX}${name}`];
}

export function expandHome(path) {
  if (path === '~') return homedir();
  if (path.startsWith('~/') || path.startsWith('~\\')) return join(homedir(), path.slice(2));
  return path;
}

export function loadEnv() {
  if (existsSync(ENV_FILE)) process.loadEnvFile(ENV_FILE);
}

export function readConfig(argv = process.argv.slice(2), env = process.env) {
  const flags = new Set(argv.filter((a) => a.startsWith('--')));
  const positional = argv.filter((a) => !a.startsWith('--'));

  const port = Number(env.PORT ?? 4317);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT must be an integer between 1 and 65535');
  const publicPort = Number(env.PUBLIC_PORT ?? port);

  const protocols = (setting(env, 'CLONE_PROTOCOLS') ?? 'https,ssh')
    .split(',')
    .map((p) => p.trim().toLowerCase())
    .filter(Boolean);
  const unknown = protocols.filter((p) => !CONFIGURABLE_PROTOCOLS.has(p));
  if (protocols.length === 0 || unknown.length > 0) {
    throw new Error(`LEGIT_CLONE_PROTOCOLS accepts https, ssh, http (got: ${unknown.join(', ') || 'nothing'})`);
  }

  const timeoutMinutes = Number(setting(env, 'CLONE_TIMEOUT_MIN') ?? 30);
  if (!Number.isFinite(timeoutMinutes) || timeoutMinutes <= 0) throw new Error('LEGIT_CLONE_TIMEOUT_MIN must be a positive number');

  const token = setting(env, 'TOKEN') || null;
  if (token && token.length < MIN_TOKEN_LENGTH) throw new Error(`LEGIT_TOKEN must be at least ${MIN_TOKEN_LENGTH} characters`);

  const rootValue = positional[0] ?? setting(env, 'ROOT') ?? '';
  return {
    root: rootValue.trim() === '' ? null : resolve(expandHome(rootValue.trim())),
    rootFromArgs: positional[0] !== undefined,
    host: env.HOST ?? '127.0.0.1',
    port,
    publicPort,
    hosts: new Set(
      (env.ALLOWED_HOSTS ?? `127.0.0.1:${port},localhost:${port}`)
        .split(',')
        .map((h) => h.trim().toLowerCase())
        .filter(Boolean),
    ),
    token,
    cloneProtocols: protocols,
    cloneTimeoutMs: timeoutMinutes * 60_000,
    open: flags.has('--open'),
  };
}
