import { mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { expandHome, readConfig } from '../server/config.js';
import { readEnvValue, setEnvValue, upsertEnv } from '../server/env-file.js';

describe('readConfig', () => {
  it('uses safe defaults', () => {
    const config = readConfig([], {});
    expect(config).toMatchObject({ host: '127.0.0.1', port: 4317, publicPort: 4317, cloneProtocols: ['https', 'ssh'], open: false, token: null });
    expect(config.root).toBeNull();
    expect(config.rootFromArgs).toBe(false);
    expect([...config.hosts]).toEqual(['127.0.0.1:4317', 'localhost:4317']);
  });

  it('reads the workspace from the environment, and marks a command line root', () => {
    expect(readConfig([], { LEGIT_ROOT: '~/Projects' }).root).toBe(join(homedir(), 'Projects'));
    expect(readConfig([], { LEGIT_ROOT: '   ' }).root).toBeNull();
    expect(readConfig(['/tmp/x'], {})).toMatchObject({ root: '/tmp/x', rootFromArgs: true });
  });

  it('prefers the command line root and reads --open', () => {
    const config = readConfig(['/tmp/work', '--open'], { LEGIT_ROOT: '/elsewhere' });
    expect(config.root).toBe('/tmp/work');
    expect(config.open).toBe(true);
  });

  it('rejects unknown clone protocols, including file and ext', () => {
    expect(() => readConfig([], { LEGIT_CLONE_PROTOCOLS: 'https,file' })).toThrow(/file/);
    expect(() => readConfig([], { LEGIT_CLONE_PROTOCOLS: 'ext' })).toThrow();
    expect(readConfig([], { LEGIT_CLONE_PROTOCOLS: 'https, http' }).cloneProtocols).toEqual(['https', 'http']);
  });

  it('rejects a short token, a bad port and a bad timeout', () => {
    expect(() => readConfig([], { LEGIT_TOKEN: 'short' })).toThrow(/16/);
    expect(() => readConfig([], { PORT: '70000' })).toThrow(/PORT/);
    expect(() => readConfig([], { LEGIT_CLONE_TIMEOUT_MIN: '0' })).toThrow(/TIMEOUT/);
  });

  it('still reads the LAZYGIT_UI_* names from before the rename, and LEGIT_* wins', () => {
    expect(readConfig([], { LAZYGIT_UI_ROOT: '/old' }).root).toBe('/old');
    expect(readConfig([], { LAZYGIT_UI_ROOT: '/old', LEGIT_ROOT: '/new' }).root).toBe('/new');
    expect(readConfig([], { LAZYGIT_UI_ROOT: '/old', LEGIT_ROOT: '' }).root).toBe('/old');
    expect(readConfig([], { LAZYGIT_UI_CLONE_PROTOCOLS: 'https' }).cloneProtocols).toEqual(['https']);
    expect(() => readConfig([], { LAZYGIT_UI_TOKEN: 'short' })).toThrow(/16/);
  });

  it('expands ~ in paths', () => {
    expect(expandHome('~/x')).toBe(join(homedir(), 'x'));
    expect(expandHome('/abs')).toBe('/abs');
  });
});

describe('.env editing', () => {
  it('replaces an existing key and keeps the other lines', () => {
    const text = 'PORT=4400\nLEGIT_ROOT=/old\n# note\n';
    const updated = upsertEnv(text, 'LEGIT_ROOT', '/new');
    expect(updated).toBe('PORT=4400\nLEGIT_ROOT=/new\n# note\n');
    expect(readEnvValue(updated, 'LEGIT_ROOT')).toBe('/new');
  });

  it('appends a missing key and refuses multi-line values', () => {
    expect(upsertEnv('', 'LEGIT_ROOT', '/x')).toBe('LEGIT_ROOT=/x\n');
    expect(upsertEnv('PORT=1\r\n', 'LEGIT_ROOT', '/x')).toBe('PORT=1\nLEGIT_ROOT=/x\n');
    expect(() => upsertEnv('', 'LEGIT_ROOT', '/x\nEVIL=1')).toThrow();
  });

  it('writes .env in place, keeping other lines and the file mode, or creates it private', () => {
    const dir = mkdtempSync(join(tmpdir(), 'legit-env-'));
    const existing = join(dir, '.env');
    writeFileSync(existing, 'PORT=4400\nLEGIT_ROOT=/old\n', { mode: 0o640 });
    setEnvValue(existing, 'LEGIT_ROOT', '/new');
    expect(readFileSync(existing, 'utf8')).toBe('PORT=4400\nLEGIT_ROOT=/new\n');
    expect(statSync(existing).mode & 0o777).toBe(0o640);
    expect(readdirSync(dir)).toEqual(['.env']);

    const created = join(dir, 'fresh.env');
    setEnvValue(created, 'LEGIT_ROOT', '/x');
    expect(statSync(created).mode & 0o777).toBe(0o600);
  });

  it('drops the old name of a setting when writing the new one', () => {
    const dir = mkdtempSync(join(tmpdir(), 'legit-env-'));
    const path = join(dir, '.env');
    writeFileSync(path, 'PORT=4400\nLAZYGIT_UI_ROOT=/old\nLAZYGIT_UI_TOKEN=keep-me-0000000000\n');
    setEnvValue(path, 'LEGIT_ROOT', '/new', { replaces: ['LAZYGIT_UI_ROOT'] });
    expect(readFileSync(path, 'utf8')).toBe('PORT=4400\nLAZYGIT_UI_TOKEN=keep-me-0000000000\nLEGIT_ROOT=/new\n');
  });
});
