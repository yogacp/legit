import { homedir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { expandHome, readConfig } from '../server/config.js';
import { readEnvValue, upsertEnv } from '../scripts/setup.js';

describe('readConfig', () => {
  it('uses safe defaults', () => {
    const config = readConfig([], {});
    expect(config).toMatchObject({ host: '127.0.0.1', port: 4317, publicPort: 4317, cloneProtocols: ['https', 'ssh'], open: false, token: null });
    expect(config.root).toBe(join(homedir(), 'Projects'));
    expect([...config.hosts]).toEqual(['127.0.0.1:4317', 'localhost:4317']);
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
});
