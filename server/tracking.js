import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { HttpError, requireConfirm, safePath } from './validate.js';

// A .gitignore line that matches exactly this path from the repository root
export function ignoreRule(path) {
  if (/[\n\r]/.test(path)) throw new HttpError(400, 'This file name cannot be written to .gitignore');
  const escaped = path.replace(/[\\*?[\]]/g, (c) => `\\${c}`).replace(/ +$/, (spaces) => spaces.replace(/ /g, '\\ '));
  return `/${escaped}`;
}

export function trackingRoutes({ repo, run, out, exclusive }) {
  const ok = { ok: true };

  async function tracked(path) {
    return (await run(['ls-files', '--error-unmatch', '--', path], { ok: [0, 1] })).code === 0;
  }

  return {
    // The files stay on disk; git just stops following them (they show as untracked until ignored)
    'POST /api/untrack': ({ body }) =>
      exclusive(async () => {
        requireConfirm(body);
        const { paths } = body;
        if (!Array.isArray(paths) || paths.length === 0 || paths.length > 5000) throw new HttpError(400, 'paths must be a non-empty array');
        const safe = paths.map(safePath);
        for (const path of safe) if (!(await tracked(path))) throw new HttpError(409, `${path} is not tracked`);
        await run(['rm', '--cached', '-r', '-q', '--', ...safe]);
        return ok;
      }),

    'POST /api/ignore': ({ body }) =>
      exclusive(async () => {
        const path = safePath(body.path);
        if (await tracked(path)) throw new HttpError(409, `${path} is tracked, so git ignores the rule. Stop tracking it first.`);
        const rule = ignoreRule(path);
        const file = join(repo, '.gitignore');
        const current = existsSync(file) ? readFileSync(file, 'utf8') : '';
        if (current.split(/\r?\n/).includes(rule)) return { ok: true, added: false };
        if (current === '') writeFileSync(file, `${rule}\n`);
        else appendFileSync(file, `${current.endsWith('\n') ? '' : '\n'}${rule}\n`);
        return { ok: true, added: true };
      }),
  };
}
