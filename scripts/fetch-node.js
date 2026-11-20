// Puts the official Node.js binary for a Rust target triple where Tauri expects the sidecar:
// src-tauri/binaries/node-<triple>[.exe]. Downloads are cached and checked against nodejs.org's SHASUMS256.txt.
// Usage: node scripts/fetch-node.js [triple]   (defaults to TAURI_ENV_TARGET_TRIPLE, then the host)
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PROJECT_DIR } from '../server/config.js';

// Pinned on purpose: the app ships exactly the runtime the test suite ran on. Newest 26.x LTS on 2026-11-10 (security release).
export const NODE_VERSION = 'v26.13.1';

const DIST = `https://nodejs.org/dist/${NODE_VERSION}`;
const CACHE = join(PROJECT_DIR, '.cache', 'node', NODE_VERSION);
const BINARIES = join(PROJECT_DIR, 'src-tauri', 'binaries');

export const PLATFORMS = {
  'aarch64-apple-darwin': { dist: 'darwin-arm64', kind: 'tar' },
  'x86_64-apple-darwin': { dist: 'darwin-x64', kind: 'tar' },
  'x86_64-unknown-linux-gnu': { dist: 'linux-x64', kind: 'tar' },
  'aarch64-unknown-linux-gnu': { dist: 'linux-arm64', kind: 'tar' },
  'x86_64-pc-windows-msvc': { dist: 'win-x64', kind: 'exe' },
  'aarch64-pc-windows-msvc': { dist: 'win-arm64', kind: 'exe' },
};

// The file in SHASUMS256.txt that holds the node binary for a platform
export function artifactFor(triple) {
  const platform = PLATFORMS[triple];
  if (!platform) throw new Error(`No Node.js build for target ${triple}. Known: ${Object.keys(PLATFORMS).join(', ')}, universal-apple-darwin`);
  return platform.kind === 'exe' ? `${platform.dist}/node.exe` : `node-${NODE_VERSION}-${platform.dist}.tar.gz`;
}

export function expectedHash(shasums, file) {
  const line = shasums.split('\n').find((l) => l.trim().endsWith(`  ${file}`));
  if (!line) throw new Error(`${file} is not listed in SHASUMS256.txt`);
  return line.trim().split(/\s+/)[0];
}

const sha256 = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');

async function download(url, path) {
  const response = await fetch(url, { signal: AbortSignal.timeout(300_000) });
  if (!response.ok) throw new Error(`Download failed (${response.status}): ${url}`);
  writeFileSync(path, Buffer.from(await response.arrayBuffer()));
}

async function shasums() {
  const path = join(CACHE, 'SHASUMS256.txt');
  if (!existsSync(path)) await download(`${DIST}/SHASUMS256.txt`, path);
  return readFileSync(path, 'utf8');
}

// Returns the path of a verified node binary for one platform
async function nodeBinary(triple) {
  const file = artifactFor(triple);
  const cached = join(CACHE, file.replaceAll('/', '-'));
  const hash = expectedHash(await shasums(), file);
  if (!existsSync(cached) || sha256(cached) !== hash) {
    process.stdout.write(`fetch-node: downloading ${file}\n`);
    await download(`${DIST}/${file}`, cached);
    if (sha256(cached) !== hash) {
      rmSync(cached, { force: true });
      throw new Error(`Checksum mismatch for ${file}; the download was removed`);
    }
  }
  if (PLATFORMS[triple].kind === 'exe') return cached;
  const extracted = join(CACHE, `${PLATFORMS[triple].dist}-node`);
  if (!existsSync(extracted)) {
    const dir = mkdtempSync(join(tmpdir(), 'legit-node-'));
    const member = `node-${NODE_VERSION}-${PLATFORMS[triple].dist}/bin/node`;
    execFileSync('tar', ['-xzf', cached, '-C', dir, member]);
    copyFileSync(join(dir, member), extracted);
    rmSync(dir, { recursive: true, force: true });
  }
  return extracted;
}

function host() {
  return execFileSync('rustc', ['--print', 'host-tuple'], { encoding: 'utf8' }).trim();
}

async function main() {
  const triple = process.argv[2] ?? process.env.TAURI_ENV_TARGET_TRIPLE ?? host();
  mkdirSync(CACHE, { recursive: true });
  mkdirSync(BINARIES, { recursive: true });
  const output = join(BINARIES, `node-${triple}${triple.includes('windows') ? '.exe' : ''}`);
  if (triple === 'universal-apple-darwin') {
    // Tauri compiles each architecture separately (each checks for its own sidecar), then bundles the universal one
    const parts = [];
    for (const arch of ['aarch64-apple-darwin', 'x86_64-apple-darwin']) {
      const part = join(BINARIES, `node-${arch}`);
      copyFileSync(await nodeBinary(arch), part);
      chmodSync(part, 0o755);
      parts.push(part);
    }
    execFileSync('lipo', ['-create', '-output', output, ...parts]);
  } else {
    copyFileSync(await nodeBinary(triple), output);
  }
  chmodSync(output, 0o755);
  process.stdout.write(`fetch-node: ${output} (Node.js ${NODE_VERSION})\n`);
}

if (process.argv[1] && import.meta.filename === process.argv[1]) {
  main().catch((error) => {
    process.stderr.write(`fetch-node: ${error.message}\n`);
    process.exit(1);
  });
}
