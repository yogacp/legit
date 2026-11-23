import { accessSync, constants, existsSync, mkdirSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { userInfo } from 'node:os';
import path from 'node:path';
import { setEnvValue } from './env-file.js';
import { HttpError } from './validate.js';

export const MAX_ENTRIES = 500;
const MAX_SHARED = 12;
const SUGGESTIONS = ['Projects', 'Developer', 'Documents', 'code', 'Code', 'src', 'dev', 'workspace', 'repos', 'git', 'GitHub'];
export const FOLDER_NAME = /^[A-Za-z0-9][A-Za-z0-9._ -]{0,99}$/;

// Operating system areas: never a workspace and never a place to create folders, also below them
const POSIX_SYSTEM = [
  '/bin', '/boot', '/dev', '/etc', '/lib', '/lib32', '/lib64', '/libx32', '/proc', '/run', '/sbin', '/snap', '/sys', '/usr',
  '/var/lib', '/var/log', '/var/cache', '/var/spool', '/var/run', '/var/lock', '/var/db',
  '/System', '/Library', '/Applications', '/cores', '/private/etc', '/private/var/db', '/private/var/log',
];
// Containers of system or other users' data: refused themselves, while folders inside them (like /var/www) stay possible
const POSIX_CONTAINERS = ['/var', '/private', '/private/var', '/home', '/Users'];
const WINDOWS_SYSTEM = ['windows', 'program files', 'program files (x86)', 'programdata'];

const pathsFor = (platform) => (platform === 'win32' ? path.win32 : path.posix);

function isInsideWith(paths, parent, child) {
  const rel = paths.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !paths.isAbsolute(rel));
}

export function isFilesystemRoot(value, platform = process.platform) {
  const paths = pathsFor(platform);
  return paths.dirname(value) === value;
}

export function isSystemPath(value, platform = process.platform) {
  if (platform === 'win32') {
    const { root } = path.win32.parse(value);
    const first = value.slice(root.length).split(/[\\/]/)[0]?.toLowerCase();
    return Boolean(first) && WINDOWS_SYSTEM.includes(first);
  }
  // macOS volumes are usually case-insensitive, so /SYSTEM is /System there
  const fold = (p) => (platform === 'darwin' ? p.toLowerCase() : p);
  const target = fold(value);
  if (POSIX_CONTAINERS.some((c) => fold(c) === target)) return true;
  return POSIX_SYSTEM.some((s) => target === fold(s) || target.startsWith(`${fold(s)}/`));
}

// Places outside home where teams keep repositories; only the existing, readable ones are offered
function defaultSharedPlaces(platform) {
  if (platform === 'win32') {
    return { places: 'DEFGHIJKLMNOPQRSTUVWXYZ'.split('').map((d) => `${d}:\\`), parents: [] };
  }
  let user = '';
  try {
    user = userInfo().username;
  } catch {
    user = '';
  }
  return {
    places: ['/srv', '/var/www', '/opt', '/data'],
    parents: ['/mnt', ...(user ? [`/media/${user}`] : []), '/media', ...(platform === 'darwin' ? ['/Volumes'] : [])],
  };
}

/*
 * Browsing, creating and choosing the workspace folder from the UI. Any folder the user can write to may be the
 * workspace, except the top of a disk, the home folder itself and operating system areas; all checks run on
 * real paths, so a symlink cannot lead into a refused place. Only folder names are ever listed.
 * A root set by the environment or the command line is locked.
 */
export function createRootManager({ home, initialRoot = null, locked = false, envFile = null, platform = process.platform, sharedPlaces = null }) {
  const homeReal = realpathSync(home);
  const shared = sharedPlaces ?? defaultSharedPlaces(platform);
  let root = initialRoot;

  const inHome = (p) => isInsideWith(path, homeReal, p);
  const display = (p) => (p === homeReal ? '~' : inHome(p) ? `~${path.sep}${path.relative(homeReal, p)}` : p);

  function resolveFolder(value) {
    if (typeof value !== 'string' || value === '' || value.length > 4096 || value.includes('\0') || !path.isAbsolute(value)) {
      throw new HttpError(400, 'Path must be an absolute folder path');
    }
    let real;
    try {
      real = realpathSync(value);
    } catch {
      throw new HttpError(404, 'Folder not found');
    }
    if (!statSync(real).isDirectory()) throw new HttpError(400, 'That path is not a folder');
    return real;
  }

  const writable = (p) => {
    try {
      accessSync(p, constants.W_OK);
      return true;
    } catch {
      return false;
    }
  };

  // Why a folder cannot be the workspace, or null when it can
  function refusal(real) {
    if (real === homeReal) return 'Choose a folder inside your home folder, not the home folder itself';
    if (isFilesystemRoot(real, platform)) return 'Choose a folder, not the top of the disk';
    if (isSystemPath(real, platform)) return 'This is a system folder';
    if (!writable(real)) return 'You cannot write to this folder';
    return null;
  }

  function crumbsFor(p) {
    if (inHome(p)) {
      const segments = p === homeReal ? [] : path.relative(homeReal, p).split(path.sep);
      return [{ label: '~', path: homeReal }, ...segments.map((label, i) => ({ label, path: path.join(homeReal, ...segments.slice(0, i + 1)) }))];
    }
    const { root: top } = path.parse(p);
    const segments = p.slice(top.length).split(path.sep).filter(Boolean);
    return [{ label: top, path: top }, ...segments.map((label, i) => ({ label, path: path.join(top, ...segments.slice(0, i + 1)) }))];
  }

  function browse(value) {
    const current = value === undefined || value === null || value === '' ? homeReal : resolveFolder(value);
    let dirents;
    try {
      dirents = readdirSync(current, { withFileTypes: true });
    } catch {
      throw new HttpError(403, 'This folder cannot be read');
    }
    const entries = [];
    for (const entry of dirents.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }))) {
      if (entry.name.startsWith('.')) continue;
      const full = path.join(current, entry.name);
      if (!entry.isDirectory()) {
        if (!entry.isSymbolicLink()) continue;
        try {
          if (!statSync(realpathSync(full)).isDirectory()) continue;
        } catch {
          continue;
        }
      }
      entries.push({ name: entry.name, path: full, isRepo: existsSync(path.join(full, '.git')) });
      if (entries.length >= MAX_ENTRIES) break;
    }
    const reason = refusal(current);
    return {
      path: current,
      display: display(current),
      crumbs: crumbsFor(current),
      parent: isFilesystemRoot(current, platform) ? null : path.dirname(current),
      canChoose: reason === null,
      reason,
      isRepo: existsSync(path.join(current, '.git')),
      entries,
      truncated: entries.length >= MAX_ENTRIES,
    };
  }

  const existingFolder = (p) => {
    try {
      return statSync(p).isDirectory() ? realpathSync(p) : null;
    } catch {
      return null;
    }
  };
  const readable = (p) => {
    try {
      accessSync(p, constants.R_OK | constants.X_OK);
      return true;
    } catch {
      return false;
    }
  };

  function sharedSuggestions() {
    const candidates = [...shared.places];
    for (const parent of shared.parents) {
      try {
        for (const entry of readdirSync(parent, { withFileTypes: true })) {
          if (!entry.name.startsWith('.') && (entry.isDirectory() || entry.isSymbolicLink())) candidates.push(path.join(parent, entry.name));
        }
      } catch {
        // A missing or unreadable /mnt or /media simply offers nothing
      }
    }
    return candidates
      .map(existingFolder)
      .filter((real) => real && readable(real) && !isSystemPath(real, platform) && !(isFilesystemRoot(real, platform) && platform !== 'win32') && !inHome(real))
      .slice(0, MAX_SHARED);
  }

  function suggestions() {
    const inside = SUGGESTIONS.map((name) => existingFolder(path.join(homeReal, name))).filter(Boolean);
    return [...inside, ...sharedSuggestions()]
      .filter((p, i, all) => all.indexOf(p) === i)
      .map((p) => ({ path: p, display: display(p) }));
  }

  function mkdir(parent, name) {
    const base = resolveFolder(parent);
    if (isSystemPath(base, platform)) throw new HttpError(400, 'Folders cannot be created in a system folder');
    if (!writable(base)) throw new HttpError(400, 'You cannot write to this folder');
    if (typeof name !== 'string' || !FOLDER_NAME.test(name) || name.endsWith('.') || name.endsWith(' ')) {
      throw new HttpError(400, 'Use letters, numbers, spaces, dots, dashes or underscores, starting with a letter or number');
    }
    const target = path.join(base, name);
    if (existsSync(target)) throw new HttpError(409, `${name} already exists here`);
    mkdirSync(target);
    return { path: target, display: display(target) };
  }

  function set(value) {
    if (locked) throw new HttpError(409, 'The workspace folder is set by the environment or the command line and cannot be changed here');
    const real = resolveFolder(value);
    const reason = refusal(real);
    if (reason) throw new HttpError(400, reason);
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
