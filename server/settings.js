import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { HttpError } from './validate.js';

export const MAX_TEMPLATE = 20_000;

export function cleanTemplate(value) {
  if (typeof value !== 'string' || value.length > MAX_TEMPLATE || value.includes('\0')) {
    throw new HttpError(400, `The template must be text of at most ${MAX_TEMPLATE} characters`);
  }
  return value.replace(/\r\n/g, '\n');
}

// Settings that belong to the person rather than to a repository, kept in the data folder (in memory when there is none)
export function createSettings({ store = null } = {}) {
  const path = store && join(store, 'settings.json');
  let data = { commitTemplate: '' };
  if (path) {
    try {
      const saved = JSON.parse(readFileSync(path, 'utf8'));
      if (typeof saved?.commitTemplate === 'string' && saved.commitTemplate.length <= MAX_TEMPLATE) data = { commitTemplate: saved.commitTemplate };
    } catch {
      // first run, or a file we cannot read: start from the defaults
    }
  }

  return {
    get: () => ({ ...data }),
    update(patch) {
      const next = { ...data };
      if (Object.hasOwn(patch, 'commitTemplate')) next.commitTemplate = cleanTemplate(patch.commitTemplate);
      data = next;
      if (path) {
        mkdirSync(store, { recursive: true, mode: 0o700 });
        const tmp = `${path}.tmp`;
        writeFileSync(tmp, JSON.stringify(data), { mode: 0o600 });
        renameSync(tmp, path);
      }
      return { ...data };
    },
  };
}
