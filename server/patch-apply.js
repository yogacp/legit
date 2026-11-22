import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { HttpError, requireConfirm } from './validate.js';

const MAX_PATCH = 900 * 1024;
const MODES = new Set(['working', 'index', 'commits']);
const MAILBOX = /^From [0-9a-f]{40} /m;

function cleanPatch(value) {
  if (typeof value !== 'string' || value.trim() === '' || value.length > MAX_PATCH || value.includes('\0')) {
    throw new HttpError(400, 'Paste or choose a patch of at most 900 KB');
  }
  return value.endsWith('\n') ? value : `${value}\n`;
}

// git apply --numstat -z: "added<TAB>deleted<TAB>path<NUL>", and for a rename "added<TAB>deleted<TAB><NUL>old<NUL>new<NUL>"
export function parseNumstat(raw) {
  const parts = raw.split('\0');
  const files = [];
  for (let i = 0; i < parts.length; i += 1) {
    const match = /^(\d+|-)\t(\d+|-)\t(.*)$/.exec(parts[i]);
    if (!match) continue;
    const count = (v) => (v === '-' ? null : Number(v));
    let path = match[3];
    if (path === '') {
      path = parts[i + 2] ?? '';
      i += 2;
    }
    if (path) files.push({ path, added: count(match[1]), deleted: count(match[2]) });
  }
  return files;
}

export function patchRoutes({ repo, run, exclusive }) {
  const ok = { ok: true };
  const mailboxCommits = (patch) => (patch.match(new RegExp(MAILBOX.source, 'gm')) ?? []).length;

  return {
    // What a patch would change and whether it applies now, without touching anything
    'POST /api/patch/check': async ({ body }) => {
      const patch = cleanPatch(body.patch);
      const stats = await run(['apply', '--numstat', '-z', '-'], { input: patch, ok: [0, 128, 1], raw: true });
      const files = stats.code === 0 ? parseNumstat(stats.stdout) : [];
      const commits = mailboxCommits(patch);
      if (files.length === 0) return { files, mailbox: commits > 0, commits, applies: false, problem: 'This is not a patch git can read' };
      // The patches of a series build on each other, so only a single one can be tried on the current files
      if (commits > 1) return { files, mailbox: true, commits, applies: null, problem: '' };
      const trial = await run(['apply', '--check', '-'], { input: patch, ok: [0, 1, 128], raw: true });
      const problem = trial.code === 0 ? '' : trial.stderr.trim().split('\n').slice(0, 3).join('\n').slice(0, 400);
      return { files, mailbox: commits > 0, commits, applies: trial.code === 0, problem };
    },

    'POST /api/patch/apply': ({ body }) =>
      exclusive(async () => {
        requireConfirm(body);
        const patch = cleanPatch(body.patch);
        if (!MODES.has(body.mode)) throw new HttpError(400, 'mode must be working, index or commits');
        if (body.mode === 'commits') {
          if (mailboxCommits(patch) === 0) throw new HttpError(409, 'Only patches made with git format-patch can be applied as commits');
          const gitDir = (await run(['rev-parse', '--absolute-git-dir'])).stdout.trim();
          if (existsSync(resolve(gitDir, 'rebase-apply')) || existsSync(resolve(gitDir, 'rebase-merge'))) {
            throw new HttpError(409, 'Finish or abort the rebase or patch already in progress first');
          }
          try {
            await run(['am', '--whitespace=nowarn', '-'], { input: patch });
          } catch (error) {
            // A patch that stops half way would leave the repository in the middle of git am
            await run(['am', '--abort'], { ok: [0, 1, 128], raw: true });
            throw error;
          }
          return { ok: true, commits: mailboxCommits(patch) };
        }
        const stats = await run(['apply', '--numstat', '-z', '-'], { input: patch, ok: [0, 1, 128], raw: true });
        await run(['apply', ...(body.mode === 'index' ? ['--index'] : []), '--whitespace=nowarn', '-'], { input: patch });
        return { ...ok, files: parseNumstat(stats.stdout).length };
      }),
  };
}
