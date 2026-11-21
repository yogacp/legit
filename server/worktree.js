import { existsSync, realpathSync } from 'node:fs';
import { basename } from 'node:path';
import { git } from './git.js';
import { parseStatus, parseWorktrees } from './parse.js';
import { HttpError, requireConfirm } from './validate.js';

// Each status runs git in another folder; past this many the list shows the rest without a change count
const MAX_STATUS = 50;

export function realOrNull(path) {
  try {
    return realpathSync(path);
  } catch {
    return null;
  }
}

// -z needs git 2.36; older versions print one field per line, which only breaks on paths with a newline
export async function listWorktrees(cwd) {
  const nul = await git(cwd, ['worktree', 'list', '--porcelain', '-z'], { raw: true });
  if (nul.code === 0) return parseWorktrees(nul.stdout, '\0');
  const lines = await git(cwd, ['-c', 'core.quotePath=false', 'worktree', 'list', '--porcelain']);
  return parseWorktrees(lines.stdout, '\n');
}

export function worktreeRoutes({ repo, run, exclusive, checkRefName, resolveCommit, workspace }) {
  const ok = { ok: true };

  function requireWorkspace() {
    if (!workspace) throw new HttpError(500, 'Worktrees need a workspace');
    return workspace;
  }

  async function findWorktree(path) {
    if (typeof path !== 'string' || path === '' || path.length > 4096 || path.includes('\0')) throw new HttpError(400, 'Invalid worktree path');
    const list = await listWorktrees(repo);
    const index = list.findIndex((w) => w.path === path);
    if (index < 0) throw new HttpError(404, 'Worktree not found. Refresh and try again.');
    return { ...list[index], main: index === 0, current: realOrNull(path) === repo };
  }

  async function changesIn(dir) {
    const res = await git(dir, ['status', '--porcelain=v2', '-z', '--untracked-files=all'], { raw: true });
    return res.code === 0 ? parseStatus(res.stdout).files.length : null;
  }

  return {
    'GET /api/worktrees': async ({ query }) => {
      const withStatus = query.get('status') === '1';
      const list = await listWorktrees(repo);
      const worktrees = [];
      for (const [index, w] of list.entries()) {
        const real = realOrNull(w.path);
        worktrees.push({
          ...w,
          // a missing folder keeps the name its tab was opened under, so the tab can be closed
          name: workspace ? workspace.nameFor(real ?? w.path) : null,
          main: index === 0,
          current: real === repo,
          missing: real === null,
          changes: withStatus && real && !w.bare && index < MAX_STATUS ? await changesIn(real) : null,
        });
      }
      return { worktrees };
    },

    'POST /api/worktree/add': ({ body }) =>
      exclusive(async () => {
        const { rel, target } = requireWorkspace().targetPath(body.folder);
        if (existsSync(target)) throw new HttpError(409, `${rel} already exists. Choose another folder.`);
        const name = await checkRefName('heads', body.branch);
        const exists = (await run(['rev-parse', '--verify', '--quiet', `refs/heads/${name}`], { ok: [0, 1] })).code === 0;
        if (body.create === true) {
          if (exists) throw new HttpError(409, `A branch named ${name} already exists`);
          const base = body.base === undefined ? 'HEAD' : await resolveCommit(body.base);
          await run(['worktree', 'add', '-b', name, '--', target, base]);
        } else {
          if (!exists) throw new HttpError(404, `Branch ${name} not found`);
          await run(['worktree', 'add', '--', target, name]);
        }
        return { ok: true, name: workspace.nameFor(realpathSync(target)) };
      }),

    'POST /api/worktree/remove': ({ body }) =>
      exclusive(async () => {
        requireConfirm(body);
        const worktree = await findWorktree(body.path);
        if (worktree.main) throw new HttpError(409, 'The main worktree cannot be removed');
        if (worktree.current) throw new HttpError(409, 'This worktree is open here. Remove it from another worktree.');
        if (worktree.locked !== null) throw new HttpError(409, 'This worktree is locked. Unlock it first.');
        const folder = basename(worktree.path);
        const force = body.force === true;
        if (force && body.confirmName !== folder) throw new HttpError(400, `Type the folder name (${folder}) to confirm`);
        try {
          await run(['worktree', 'remove', ...(force ? ['--force'] : []), '--', worktree.path]);
        } catch (error) {
          if (!force && /modified or untracked files/.test(error.message)) {
            throw new HttpError(409, `${folder} has uncommitted changes`, { code: 'dirty', folder });
          }
          throw error;
        }
        return ok;
      }),

    'POST /api/worktree/lock': ({ body }) =>
      exclusive(async () => {
        const worktree = await findWorktree(body.path);
        if (worktree.main) throw new HttpError(409, 'The main worktree cannot be locked');
        // the reason comes back in the line-based list output, so it stays on one line
        const reason = typeof body.reason === 'string' ? body.reason.replace(/\s+/g, ' ').trim().slice(0, 200) : '';
        await run(['worktree', 'lock', ...(reason ? ['--reason', reason] : []), '--', worktree.path]);
        return ok;
      }),

    'POST /api/worktree/unlock': ({ body }) =>
      exclusive(async () => {
        const worktree = await findWorktree(body.path);
        await run(['worktree', 'unlock', '--', worktree.path]);
        return ok;
      }),

    'POST /api/worktree/prune': ({ body }) =>
      exclusive(async () => {
        requireConfirm(body);
        await run(['worktree', 'prune']);
        return ok;
      }),
  };
}
