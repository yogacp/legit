import { accessSync, constants, existsSync, mkdirSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, join, relative, sep } from 'node:path';
import { HttpError } from './validate.js';
import { isInside, SKIP } from './workspace.js';
import { FOLDER_NAME, MAX_ENTRIES } from './workspace-root.js';

// Browsing and creating folders for a clone destination. Everything here stays inside the workspace: a path is
// resolved with realpath first, so ".." and symlinks that lead out are refused or left out of the listing.

const toSlash = (path) => path.split(sep).join('/');

const writable = (path) => {
  try {
    accessSync(path, constants.W_OK | constants.X_OK);
    return true;
  } catch {
    return false;
  }
};

export function workspaceDirsRoutes({ getWorkspace, display = (path) => path }) {
  function resolveInside(workspace, value) {
    if (value === undefined || value === null || value === '') return workspace.root;
    if (typeof value !== 'string' || value.length > 4096 || value.includes('\0') || !isAbsolute(value)) throw new HttpError(400, 'Invalid folder');
    let real;
    try {
      real = realpathSync(value);
    } catch {
      throw new HttpError(404, 'Folder not found');
    }
    if (!isInside(workspace.root, real)) throw new HttpError(400, 'Folder must be inside the workspace');
    if (!statSync(real).isDirectory()) throw new HttpError(400, 'Not a folder');
    return real;
  }

  const crumbsFor = (root, current) => {
    const segments = current === root ? [] : relative(root, current).split(sep);
    return [{ label: display(root), path: root }, ...segments.map((label, i) => ({ label, path: join(root, ...segments.slice(0, i + 1)) }))];
  };

  function browse(workspace, value) {
    const root = workspace.root;
    const current = resolveInside(workspace, value);
    let dirents;
    try {
      dirents = readdirSync(current, { withFileTypes: true });
    } catch {
      throw new HttpError(403, 'This folder cannot be read');
    }
    const entries = [];
    for (const entry of dirents.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }))) {
      if (entry.name.startsWith('.') || SKIP.has(entry.name)) continue;
      const full = join(current, entry.name);
      if (!entry.isDirectory()) {
        if (!entry.isSymbolicLink()) continue;
        try {
          const real = realpathSync(full);
          if (!statSync(real).isDirectory() || !isInside(root, real)) continue;
        } catch {
          continue;
        }
      }
      entries.push({ name: entry.name, path: full, isRepo: existsSync(join(full, '.git')) });
      if (entries.length >= MAX_ENTRIES) break;
    }
    const canChoose = writable(current);
    return {
      path: current,
      display: display(current),
      rel: current === root ? '' : toSlash(relative(root, current)),
      // The repository list shows repositories up to two folders deep, so a clone directly inside this folder is listed
      // only when this folder is the workspace itself or one of its direct subfolders
      listed: current === root || !toSlash(relative(root, current)).includes('/'),
      crumbs: crumbsFor(root, current),
      parent: current === root ? null : join(current, '..'),
      canChoose,
      reason: canChoose ? null : 'You cannot write to this folder',
      isRepo: existsSync(join(current, '.git')),
      entries,
      truncated: entries.length >= MAX_ENTRIES,
    };
  }

  function mkdir(workspace, parent, name) {
    if (typeof parent !== 'string' || parent === '') throw new HttpError(400, 'Choose the folder to create it in');
    const base = resolveInside(workspace, parent);
    if (!writable(base)) throw new HttpError(400, 'You cannot write to this folder');
    if (typeof name !== 'string' || !FOLDER_NAME.test(name) || name.endsWith('.') || name.endsWith(' ')) {
      throw new HttpError(400, 'Use letters, numbers, spaces, dots, dashes or underscores, starting with a letter or number');
    }
    const target = join(base, name);
    if (existsSync(target)) throw new HttpError(409, `${name} already exists here`);
    try {
      mkdirSync(target);
    } catch (error) {
      throw new HttpError(error?.code === 'EEXIST' ? 409 : 400, error?.code === 'EEXIST' ? `${name} already exists here` : 'The folder could not be created');
    }
    return { path: target, display: display(target), rel: toSlash(relative(workspace.root, target)) };
  }

  return {
    'GET /api/workspace/dirs': async ({ query }) => {
      const values = query.getAll('path');
      if (values.length > 1) throw new HttpError(400, 'Query parameter "path" must appear at most once');
      return browse(getWorkspace(), values[0]);
    },
    'POST /api/workspace/mkdir': async ({ body }) => mkdir(getWorkspace(), body.parent, body.name),
  };
}
