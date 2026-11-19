import { existsSync, realpathSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { git } from './git.js';
import { HttpError } from './validate.js';

const SKIP = new Set(['node_modules', 'vendor', 'dist', 'build', 'target']);
const MAX_DEPTH = 2;
const MAX_REPOS = 500;

export function isInside(root, candidate) {
  const rel = relative(root, candidate);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

export function safeRelative(value, label = 'path') {
  if (typeof value !== 'string' || value === '' || value.length > 1024 || value.includes('\0')) {
    throw new HttpError(400, `Invalid ${label}`);
  }
  if (value === '.') return value;
  const segments = value.split(/[\\/]/);
  if (isAbsolute(value) || /^[a-zA-Z]:/.test(value) || segments.some((s) => s === '..' || s === '' || s === '.')) {
    throw new HttpError(400, `${label} must be a relative path inside the workspace`);
  }
  return value;
}

const toSlash = (p) => p.split(sep).join('/');

export async function listRepos(root) {
  const found = [];
  if (existsSync(join(root, '.git'))) found.push('.');

  async function walk(dir, depth) {
    if (depth > MAX_DEPTH || found.length >= MAX_REPOS) return;
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (found.length >= MAX_REPOS) return;
      if (!entry.isDirectory() || entry.name.startsWith('.') || SKIP.has(entry.name)) continue;
      const full = join(dir, entry.name);
      if (existsSync(join(full, '.git'))) found.push(toSlash(relative(root, full)));
      else await walk(full, depth + 1);
    }
  }

  await walk(root, 1);
  return found;
}

export function createWorkspace(rootInput) {
  const root = realpathSync(rootInput);
  const resolved = new Map();

  async function resolveRepo(name) {
    const rel = safeRelative(name, 'repo');
    if (resolved.has(rel)) return resolved.get(rel);

    let real;
    try {
      real = realpathSync(resolve(root, rel));
    } catch {
      throw new HttpError(404, 'Repository not found');
    }
    if (!isInside(root, real)) throw new HttpError(400, 'Repository must be inside the workspace');

    const top = await git(real, ['rev-parse', '--show-toplevel'], { raw: true });
    if (top.code !== 0) {
      if (/dubious ownership/.test(top.stderr)) {
        throw new HttpError(409, 'Git refuses this repository (dubious ownership). Run the doctor for the fix.');
      }
      throw new HttpError(404, 'Not a git repository');
    }
    if (realpathSync(top.stdout.trim()) !== real) {
      throw new HttpError(400, 'Choose the top-level folder of the repository');
    }
    resolved.set(rel, real);
    return real;
  }

  function nearestExistingInside(target) {
    let dir = target;
    while (!existsSync(dir)) {
      const parent = dirname(dir);
      if (parent === dir) return false;
      dir = parent;
    }
    return isInside(root, realpathSync(dir));
  }

  function targetPath(name) {
    const rel = safeRelative(name, 'folder');
    if (rel === '.') throw new HttpError(400, 'Choose a folder name for the clone');
    const target = resolve(root, rel);
    if (!isInside(root, target) || !nearestExistingInside(target)) {
      throw new HttpError(400, 'Folder must stay inside the workspace');
    }
    return { rel: toSlash(rel), target };
  }

  return { root, resolveRepo, targetPath, list: () => listRepos(root) };
}
