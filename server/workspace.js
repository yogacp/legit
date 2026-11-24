import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { git } from './git.js';
import { HttpError } from './validate.js';
import { listWorktrees, realOrNull } from './worktree.js';

export const SKIP = new Set(['node_modules', 'vendor', 'dist', 'build', 'target']);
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

  // Inside the workspace a repository is named by its relative path; a linked worktree outside it by its absolute path
  const nameFor = (real) => (isInside(root, real) ? toSlash(relative(root, real)) || '.' : real);

  async function resolveRepo(name) {
    if (typeof name === 'string' && (isAbsolute(name) || /^[a-zA-Z]:[\\/]/.test(name))) return resolveOutsideWorktree(name);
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

  // A folder outside the workspace opens only as a linked worktree of a workspace repository, and only while
  // that repository's own worktree list names it; the .git file there merely says which repository to ask.
  // Checked on every request (one git call), so a worktree removed elsewhere stops opening at once
  async function resolveOutsideWorktree(value) {
    if (value.length > 4096 || value.includes('\0')) throw new HttpError(400, 'Invalid repo');
    const real = realOrNull(value);
    if (!real) throw new HttpError(404, 'Repository not found');
    if (isInside(root, real)) return resolveRepo(nameFor(real));

    const main = mainRepositoryOf(real);
    if (!main || !isInside(root, main)) throw new HttpError(400, 'Repository must be inside the workspace');
    const mainReal = await resolveRepo(nameFor(main));
    const listed = (await listWorktrees(mainReal)).some((w) => realOrNull(w.path) === real);
    if (!listed) throw new HttpError(400, 'Repository must be inside the workspace');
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
    if (rel === '.') throw new HttpError(400, 'Choose a folder name');
    const target = resolve(root, rel);
    if (!isInside(root, target) || !nearestExistingInside(target)) {
      throw new HttpError(400, 'Folder must stay inside the workspace');
    }
    return { rel: toSlash(rel), target };
  }

  return { root, resolveRepo, targetPath, nameFor, list: () => listRepos(root) };
}

// Follows "gitdir: …/.git/worktrees/<id>" and its commondir back to the main repository's folder
function mainRepositoryOf(dir) {
  try {
    const dotGit = join(dir, '.git');
    if (!lstatSync(dotGit).isFile()) return null;
    const pointer = /^gitdir: (.+)$/m.exec(readFileSync(dotGit, 'utf8').slice(0, 4096));
    if (!pointer) return null;
    const gitdir = resolve(dir, pointer[1].trim());
    const common = resolve(gitdir, readFileSync(join(gitdir, 'commondir'), 'utf8').trim());
    return basename(common) === '.git' ? realpathSync(dirname(common)) : null;
  } catch {
    return null;
  }
}
