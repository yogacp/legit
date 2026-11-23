import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { cleanPattern, parseTracked } from '../server/lfs.js';
import { makeRepo, sh, startServer, write } from './helpers.js';

// git-lfs is not installed on every machine, so a small stand-in with the same command line and output format
// is put first on PATH: the tests check what Legit sends and how it reads the answers, not git-lfs itself
const STUB = `#!/bin/sh
case "$1" in
  version) echo "git-lfs/3.5.1 (stub)";;
  install) git config --local filter.lfs.clean "git-lfs clean -- %f";;
  track)
    if [ -z "$2" ]; then
      echo "Listing tracked patterns"
      grep "filter=lfs" .gitattributes 2>/dev/null | while read -r pattern rest; do echo "    $pattern (.gitattributes)"; done
      echo "Listing excluded patterns"
    else
      echo "$2 filter=lfs diff=lfs merge=lfs -text" >> .gitattributes
      echo "Tracking \\"$2\\""
    fi;;
  untrack) grep -v -F -x "$2 filter=lfs diff=lfs merge=lfs -text" .gitattributes > .gitattributes.new; mv .gitattributes.new .gitattributes; echo "Untracking \\"$2\\"";;
  ls-files) cat "$(git rev-parse --git-dir)/stub-lfs-files" 2>/dev/null;;
  *) echo "stub: unknown command $1" >&2; exit 2;;
esac
`;

let dir;
let oldPath;
let oldGlobal;
let repo;
let server;
const json = async (res) => res.json();

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'legit-lfs-stub-'));
  writeFileSync(join(dir, 'git-lfs'), STUB);
  chmodSync(join(dir, 'git-lfs'), 0o755);
  oldPath = process.env.PATH;
  oldGlobal = process.env.GIT_CONFIG_GLOBAL;
});
afterAll(() => {
  process.env.PATH = oldPath;
  if (oldGlobal === undefined) delete process.env.GIT_CONFIG_GLOBAL;
  else process.env.GIT_CONFIG_GLOBAL = oldGlobal;
});
beforeEach(async () => {
  process.env.PATH = `${dir}:${oldPath}`;
  // a git-lfs set up in the developer's own git config must not decide the result
  process.env.GIT_CONFIG_GLOBAL = '/dev/null';
  repo = makeRepo();
  server = await startServer(repo);
});
afterEach(() => server.close());

describe('parsers', () => {
  it('reads the tracked patterns and nothing else', () => {
    const raw = 'Listing tracked patterns\n    *.psd (.gitattributes)\n    assets/*.bin (sub/.gitattributes)\nListing excluded patterns\n    *.keep (.gitattributes)\n';
    expect(parseTracked(raw)).toEqual([{ pattern: '*.psd', source: '.gitattributes' }, { pattern: 'assets/*.bin', source: 'sub/.gitattributes' }]);
    expect(parseTracked('')).toEqual([]);
  });

  it('accepts file patterns and refuses anything that could be an option or a path trick', () => {
    for (const ok of ['*.psd', 'assets/*.bin', '/build/*.zip', 'data[0-9].csv', '{a,b}.png']) expect(cleanPattern(ok)).toBe(ok);
    for (const bad of ['', '-x', '--all', '../x', 'a/../b', 'a b', 'a\nb', 'a"b', '$(id)', '`id`', 'a;b', 5, undefined, 'x'.repeat(201)]) {
      expect(() => cleanPattern(bad), String(bad)).toThrow();
    }
  });
});

describe('without git-lfs', () => {
  it('says it is not installed and refuses to act', async () => {
    process.env.PATH = '/usr/bin:/bin';
    expect(await json(await server.get('/api/lfs'))).toEqual({ installed: false });
    for (const [path, body] of [['/api/lfs/install', {}], ['/api/lfs/track', { pattern: '*.psd' }], ['/api/lfs/untrack', { pattern: '*.psd', confirm: true }]]) {
      expect((await server.post(path, body)).status).toBe(409);
    }
  });
});

describe('with git-lfs', () => {
  it('sets up the repository, tracks and untracks patterns and shows its files', async () => {
    expect(await json(await server.get('/api/lfs'))).toMatchObject({ installed: true, enabled: false, patterns: [], files: 0 });
    expect((await server.post('/api/lfs/install', {})).status).toBe(200);
    expect(sh(repo, 'config', '--local', 'filter.lfs.clean').trim()).toBe('git-lfs clean -- %f');

    expect((await server.post('/api/lfs/track', { pattern: '*.psd' })).status).toBe(200);
    expect((await server.post('/api/lfs/track', { pattern: 'assets/*.bin' })).status).toBe(200);
    write(repo, '.git/stub-lfs-files', 'assets/a.bin\ndesign.psd\n');
    expect(await json(await server.get('/api/lfs'))).toEqual({
      installed: true,
      enabled: true,
      patterns: [{ pattern: '*.psd', source: '.gitattributes' }, { pattern: 'assets/*.bin', source: '.gitattributes' }],
      files: 2,
      sample: ['assets/a.bin', 'design.psd'],
    });

    expect((await server.post('/api/lfs/untrack', { pattern: '*.psd' })).status).toBe(400);
    expect((await server.post('/api/lfs/untrack', { pattern: '*.png', confirm: true })).status).toBe(404);
    expect((await server.post('/api/lfs/untrack', { pattern: '*.psd', confirm: true })).status).toBe(200);
    expect(readFileSync(join(repo, '.gitattributes'), 'utf8')).toBe('assets/*.bin filter=lfs diff=lfs merge=lfs -text\n');
  });

  it('refuses patterns that are not plain file patterns', async () => {
    for (const pattern of ['-x', '--all', '../x', 'a b', '$(id)', '']) expect((await server.post('/api/lfs/track', { pattern })).status).toBe(400);
    expect((await server.post('/api/lfs/untrack', { pattern: '-x', confirm: true })).status).toBe(400);
  });
});
