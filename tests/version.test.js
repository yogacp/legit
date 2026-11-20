import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { PROJECT_DIR } from '../server/config.js';
import { makeRoot, startServer } from './helpers.js';

const read = (path) => readFileSync(join(PROJECT_DIR, path), 'utf8');
const packageVersion = JSON.parse(read('package.json')).version;

let server;
afterEach(async () => server?.close());

// A release changes the version in several files; a missed one ships an app that reports the wrong version
describe('version', () => {
  it('is a semantic version', () => {
    expect(packageVersion).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it('is the same in package.json, the lockfile, the desktop app config and Cargo files', () => {
    const lock = JSON.parse(read('package-lock.json'));
    expect(lock.version).toBe(packageVersion);
    expect(lock.packages[''].version).toBe(packageVersion);
    expect(JSON.parse(read('src-tauri/tauri.conf.json')).version).toBe(packageVersion);
    expect(/^version = "([^"]+)"/m.exec(read('src-tauri/Cargo.toml'))?.[1]).toBe(packageVersion);
    expect(/name = "legit"\nversion = "([^"]+)"/.exec(read('src-tauri/Cargo.lock'))?.[1]).toBe(packageVersion);
  });

  it('is what the server reports', async () => {
    server = await startServer(makeRoot(), { repoName: null });
    const meta = await (await server.get('/api/meta')).json();
    expect(meta.version).toBe(packageVersion);
  });

  it('reports the Node.js and git versions and the settings folder for Settings › About', async () => {
    server = await startServer(makeRoot(), { repoName: null, dataDir: '/tmp/legit-settings-test' });
    const meta = await (await server.get('/api/meta')).json();
    expect(meta.node).toBe(process.versions.node);
    expect(meta.git).toMatch(/^\d+\.\d+\.\d+$/);
    expect(meta.dataDir).toBe('/tmp/legit-settings-test');
  });

  it('has an entry in CHANGELOG.md', () => {
    expect(read('CHANGELOG.md')).toMatch(new RegExp(`^## \\[?${packageVersion.replaceAll('.', '\\.')}\\]?`, 'm'));
  });
});
