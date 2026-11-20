import { describe, expect, it } from 'vitest';
import { artifactFor, expectedHash, NODE_VERSION, PLATFORMS } from '../scripts/fetch-node.js';

const SHASUMS = [
  `aaaa1111  node-${NODE_VERSION}-darwin-arm64.tar.gz`,
  `bbbb2222  node-${NODE_VERSION}-darwin-arm64.tar.gz.extra`,
  `cccc3333  win-x64/node.exe`,
  `dddd4444  win-x64/node.lib`,
].join('\n');

describe('fetch-node', () => {
  it('maps each Tauri target triple to the matching Node.js download', () => {
    expect(artifactFor('aarch64-apple-darwin')).toBe(`node-${NODE_VERSION}-darwin-arm64.tar.gz`);
    expect(artifactFor('x86_64-unknown-linux-gnu')).toBe(`node-${NODE_VERSION}-linux-x64.tar.gz`);
    expect(artifactFor('x86_64-pc-windows-msvc')).toBe('win-x64/node.exe');
    expect(Object.keys(PLATFORMS)).toHaveLength(6);
  });

  it('refuses an unknown target', () => {
    expect(() => artifactFor('riscv64gc-unknown-linux-gnu')).toThrow(/No Node.js build/);
  });

  it('reads the hash of exactly the requested file', () => {
    expect(expectedHash(SHASUMS, `node-${NODE_VERSION}-darwin-arm64.tar.gz`)).toBe('aaaa1111');
    expect(expectedHash(SHASUMS, 'win-x64/node.exe')).toBe('cccc3333');
    expect(() => expectedHash(SHASUMS, 'linux-x64/node')).toThrow(/not listed/);
  });

  it('pins an exact version', () => {
    expect(NODE_VERSION).toMatch(/^v\d+\.\d+\.\d+$/);
  });
});
