import { existsSync, mkdirSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import { setEnvValue } from './env-file.js';
import { HttpError } from './validate.js';

const MAX_ENTRIES = 500;
const SUGGESTIONS = ['Projects', 'Developer', 'Documents', 'code', 'Code', 'src', 'dev', 'workspace', 'repos', 'git', 'GitHub'];
const FOLDER_NAME = /^[A-Za-z0-9][A-Za-z0-9._ -]{0,99}$/;

const isInside = (parent, child) => {
  const rel = relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
};

/*
 * Browsing, creating and choosing the workspace folder from the UI. Everything is confined to the
 * user's home folder (checked on real paths, so symlinks cannot lead out), and only folder names
 * are ever listed. A root set by the environment or the command line is locked.
 */
export function createRootManager({ home, initialRoot = null, locked = false, envFile = null }) {
  const homeReal = realpathSync(home);
  let root = initialRoot;

  const display = (path) => (path === homeReal ? '~' : isInside(homeReal, path) ? `~${sep}${relative(homeReal, path)}` : path);

  function resolveInHome(value, { allowHome = true } = {}) {
    if (typeof value !== 'string' || value === '' || value.length > 4096 || value.includes('\0') || !isAbsolute(value)) {
      throw new HttpError(400, 'Path must be an absolute folder path');
    }
    let real;
    try {
      real = realpathSync(value);
    } catch {
      throw new HttpError(404, 'Folder not found');
    }
    if (!isInside(homeReal, real)) throw new HttpError(400, 'Choose a folder inside your home folder');
    if (!allowHome && real === homeReal) throw new HttpError(400, 'Choose a folder inside your home folder, not the home folder itself');
    if (!statSync(real).isDirectory()) throw new HttpError(400, 'That path is not a folder');
    return real;
  }

  function browse(value) {
    const path = value === undefined || value === null || value === '' ? homeReal : resolveInHome(value);
    let dirents;
    try {
      dirents = readdirSync(path, { withFileTypes: true });
    } catch {
      throw new HttpError(403, 'This folder cannot be read');
    }
    const entries = [];
    for (const entry of dirents.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }))) {
      if (entry.name.startsWith('.')) continue;
      const full = join(path, entry.name);
      if (!entry.isDirectory()) {
        if (!entry.isSymbolicLink()) continue;
        try {
          const target = realpathSync(full);
          if (!statSync(target).isDirectory() || !isInside(homeReal, target)) continue;
        } catch {
          continue;
        }
      }
      entries.push({ name: entry.name, path: full, isRepo: existsSync(join(full, '.git')) });
      if (entries.length >= MAX_ENTRIES) break;
    }
    const segments = path === homeReal ? [] : relative(homeReal, path).split(sep);
    const crumbs = [{ label: '~', path: homeReal }, ...segments.map((label, i) => ({ label, path: join(homeReal, ...segments.slice(0, i + 1)) }))];
    return {
      path,
      display: display(path),
      crumbs,
      parent: path === homeReal ? null : dirname(path),
      canChoose: path !== homeReal,
      isRepo: existsSync(join(path, '.git')),
      entries,
      truncated: entries.length >= MAX_ENTRIES,
    };
  }

  function suggestions() {
    return SUGGESTIONS.map((name) => join(homeReal, name))
      .filter((path) => {
        try {
          return statSync(path).isDirectory();
        } catch {
          return false;
        }
      })
      .map((path) => ({ path: realpathSync(path), display: display(realpathSync(path)) }))
      .filter((s, i, all) => all.findIndex((o) => o.path === s.path) === i);
  }

  function mkdir(parent, name) {
    const base = resolveInHome(parent);
    if (typeof name !== 'string' || !FOLDER_NAME.test(name) || name.endsWith('.') || name.endsWith(' ')) {
      throw new HttpError(400, 'Use letters, numbers, spaces, dots, dashes or underscores, starting with a letter or number');
    }
    const target = join(base, name);
    if (existsSync(target)) throw new HttpError(409, `${name} already exists here`);
    mkdirSync(target);
    return { path: target, display: display(target) };
  }

  function set(value) {
    if (locked) throw new HttpError(409, 'The workspace folder is set by the environment or the command line and cannot be changed here');
    const real = resolveInHome(value, { allowHome: false });
    if (envFile) setEnvValue(envFile, 'LEGIT_ROOT', real, { replaces: ['LAZYGIT_UI_ROOT'] });
    root = real;
    return real;
  }

  return {
    get root() {
      return root;
    },
    locked,
    home: homeReal,
    display,
    browse,
    suggestions,
    mkdir,
    set,
  };
}
