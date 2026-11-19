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
    expect(readConfig([], { LAZYGIT_UI_ROOT: '~/Projects' }).root).toBe(join(homedir(), 'Projects'));
    expect(readConfig([], { LAZYGIT_UI_ROOT: '   ' }).root).toBeNull();
    expect(readConfig(['/tmp/x'], {})).toMatchObject({ root: '/tmp/x', rootFromArgs: true });
  });

  it('prefers the command line root and reads --open', () => {
    const config = readConfig(['/tmp/work', '--open'], { LAZYGIT_UI_ROOT: '/elsewhere' });
    expect(config.root).toBe('/tmp/work');
    expect(config.open).toBe(true);
  });

  it('rejects unknown clone protocols, including file and ext', () => {
    expect(() => readConfig([], { LAZYGIT_UI_CLONE_PROTOCOLS: 'https,file' })).toThrow(/file/);
    expect(() => readConfig([], { LAZYGIT_UI_CLONE_PROTOCOLS: 'ext' })).toThrow();
    expect(readConfig([], { LAZYGIT_UI_CLONE_PROTOCOLS: 'https, http' }).cloneProtocols).toEqual(['https', 'http']);
  });

  it('rejects a short token, a bad port and a bad timeout', () => {
    expect(() => readConfig([], { LAZYGIT_UI_TOKEN: 'short' })).toThrow(/16/);
    expect(() => readConfig([], { PORT: '70000' })).toThrow(/PORT/);
    expect(() => readConfig([], { LAZYGIT_UI_CLONE_TIMEOUT_MIN: '0' })).toThrow(/TIMEOUT/);
  });

  it('expands ~ in paths', () => {
    expect(expandHome('~/x')).toBe(join(homedir(), 'x'));
    expect(expandHome('/abs')).toBe('/abs');
  });
});

describe('.env editing', () => {
  it('replaces an existing key and keeps the other lines', () => {
    const text = 'PORT=4400\nLAZYGIT_UI_ROOT=/old\n# note\n';
    const updated = upsertEnv(text, 'LAZYGIT_UI_ROOT', '/new');
    expect(updated).toBe('PORT=4400\nLAZYGIT_UI_ROOT=/new\n# note\n');
    expect(readEnvValue(updated, 'LAZYGIT_UI_ROOT')).toBe('/new');
  });

  it('appends a missing key and refuses multi-line values', () => {
    expect(upsertEnv('', 'LAZYGIT_UI_ROOT', '/x')).toBe('LAZYGIT_UI_ROOT=/x\n');
    expect(upsertEnv('PORT=1\r\n', 'LAZYGIT_UI_ROOT', '/x')).toBe('PORT=1\nLAZYGIT_UI_ROOT=/x\n');
    expect(() => upsertEnv('', 'LAZYGIT_UI_ROOT', '/x\nEVIL=1')).toThrow();
  });

  it('writes .env in place, keeping other lines and the file mode, or creates it private', () => {
    const dir = mkdtempSync(join(tmpdir(), 'lazygit-ui-env-'));
    const existing = join(dir, '.env');
    writeFileSync(existing, 'PORT=4400\nLAZYGIT_UI_ROOT=/old\n', { mode: 0o640 });
    setEnvValue(existing, 'LAZYGIT_UI_ROOT', '/new');
    expect(readFileSync(existing, 'utf8')).toBe('PORT=4400\nLAZYGIT_UI_ROOT=/new\n');
    expect(statSync(existing).mode & 0o777).toBe(0o640);
    expect(readdirSync(dir)).toEqual(['.env']);

    const created = join(dir, 'fresh.env');
    setEnvValue(created, 'LAZYGIT_UI_ROOT', '/x');
    expect(statSync(created).mode & 0o777).toBe(0o600);
  });
});
