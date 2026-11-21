import { filePathspec } from './history.js';
import { detectEditStop, detectOperations } from './operation.js';
import { clearPlanIfFinished, rebaseEditorEnv } from './rebase.js';
import { hunkPatch, PATCH_DIFF_FLAGS, splitHunks, workingDiffArgs } from './patch.js';
import { HttpError, requireConfirm, safeBranchName, safePath } from './validate.js';

const RESET_MODES = new Set(['soft', 'mixed', 'hard']);
const HUNK_ID = /^[0-9a-f]{16}$/;
const APPLY = ['apply', '--whitespace=nowarn'];
const OPERATION_COMMANDS = {
  // --no-edit alone keeps the "# Conflicts:" comment lines in the merge message
  merge: { continue: ['commit', '--no-edit', '--cleanup=strip'], abort: ['merge', '--abort'] },
  rebase: { continue: ['rebase', '--continue'], abort: ['rebase', '--abort'], skip: ['rebase', '--skip'] },
  'cherry-pick': { continue: ['cherry-pick', '--continue'], abort: ['cherry-pick', '--abort'], skip: ['cherry-pick', '--skip'] },
  revert: { continue: ['revert', '--continue'], abort: ['revert', '--abort'], skip: ['revert', '--skip'] },
};

function hunkRef(body) {
  if (!Number.isInteger(body.index) || body.index < 0 || body.index > 100_000) throw new HttpError(400, 'index must be a hunk number');
  if (typeof body.id !== 'string' || !HUNK_ID.test(body.id)) throw new HttpError(400, 'id must be the hunk id from the diff');
  return { index: body.index, id: body.id };
}

const STALE = 'The file changed since it was shown. Refresh and try again.';

export function actionRoutes({ repo, run, out, exclusive, currentBranch, resolveCommit, commitList, parentsOf, baseOf, switchBranch, checkRefName }) {
  const ok = { ok: true };

  async function requireBranch() {
    const branch = await currentBranch();
    if (!branch) throw new HttpError(409, 'Check out a branch first (HEAD is detached)');
    return branch;
  }

  const mainlineArgs = async (hash) => ((await parentsOf(hash)).length > 1 ? ['-m', '1'] : []);

  // Each merge commit needs its own -m choice, so a list of commits may not contain one
  async function refuseMerges(hashes, verb) {
    for (const hash of hashes) {
      if ((await parentsOf(hash)).length > 1) throw new HttpError(409, `${hash.slice(0, 7)} is a merge commit; merge commits can only be ${verb} one at a time`);
    }
  }

  return {
    'POST /api/commit/checkout': ({ body }) =>
      exclusive(async () => {
        await run(['switch', '--detach', await resolveCommit(body.hash)]);
        return ok;
      }),

    'POST /api/commit/branch': ({ body }) =>
      exclusive(async () => {
        const hash = await resolveCommit(body.hash);
        const name = await checkRefName('heads', body.name);
        await run(body.checkout === true ? ['switch', '-c', name, hash] : ['branch', name, hash]);
        return ok;
      }),

    'POST /api/commit/tag': ({ body }) =>
      exclusive(async () => {
        const hash = await resolveCommit(body.hash);
        const name = await checkRefName('tags', body.name);
        const message = typeof body.message === 'string' ? body.message.trim().slice(0, 20_000) : '';
        if (message) await run(['tag', '-a', '-F', '-', name, hash], { input: `${message}\n` });
        else await run(['tag', name, hash]);
        return ok;
      }),

    'POST /api/commit/merge': ({ body }) =>
      exclusive(async () => {
        const hash = await resolveCommit(body.hash);
        let target = hash;
        if (body.ref !== undefined) {
          // a branch name gives git's usual "Merge branch 'x'" message; it must point at the same commit
          const name = safeBranchName(body.ref);
          const local = await run(['rev-parse', '--verify', '--quiet', `refs/heads/${name}^{commit}`], { ok: [0, 1] });
          const remote = local.code === 0 ? local : await run(['rev-parse', '--verify', '--quiet', `refs/remotes/${name}^{commit}`], { ok: [0, 1] });
          if (remote.code !== 0 || remote.stdout.trim() !== hash) throw new HttpError(409, `${name} no longer points at this commit. Refresh and try again.`);
          // the short name gives the nicer message, but only if git resolves it to the same commit (a tag may shadow it)
          const short = await run(['rev-parse', '--verify', '--quiet', `${name}^{commit}`], { ok: [0, 1] });
          target = short.code === 0 && short.stdout.trim() === hash ? name : local.code === 0 ? `refs/heads/${name}` : `refs/remotes/${name}`;
        }
        await run(['merge', '--no-edit', target]);
        return ok;
      }),

    'POST /api/commit/rebase': ({ body }) =>
      exclusive(async () => {
        const hash = await resolveCommit(body.hash);
        await requireBranch();
        await run(['rebase', hash]);
        return ok;
      }),

    'POST /api/commit/reset': ({ body }) =>
      exclusive(async () => {
        const hash = await resolveCommit(body.hash);
        if (!RESET_MODES.has(body.mode)) throw new HttpError(400, 'mode must be soft, mixed or hard');
        requireConfirm(body);
        const branch = (await currentBranch()) ?? 'HEAD';
        if (body.mode === 'hard' && body.confirmName !== branch) {
          throw new HttpError(400, `Type the branch name (${branch}) to confirm a hard reset`);
        }
        await run(['reset', `--${body.mode}`, hash]);
        return ok;
      }),

    // Several commits: reverted newest first, so each revert applies to the state the later commits left
    'POST /api/commit/revert': ({ body }) =>
      exclusive(async () => {
        const hashes = await commitList(body.hash, body.hashes);
        if (hashes.length === 1) {
          await run(['revert', '--no-edit', ...(await mainlineArgs(hashes[0])), hashes[0]]);
          return ok;
        }
        await refuseMerges(hashes, 'reversed');
        await run(['revert', '--no-edit', ...hashes.reverse()]);
        return ok;
      }),

    // Several commits: applied oldest first in one cherry-pick, so a conflict stops in git's sequencer
    'POST /api/commit/cherry-pick': ({ body }) =>
      exclusive(async () => {
        const hashes = await commitList(body.hash, body.hashes);
        if (hashes.length === 1) {
          await run(['cherry-pick', ...(await mainlineArgs(hashes[0])), hashes[0]]);
          return ok;
        }
        await refuseMerges(hashes, 'cherry-picked');
        await run(['cherry-pick', ...hashes]);
        return ok;
      }),

    'POST /api/commit/reverse': ({ body }) =>
      exclusive(async () => {
        const hash = await resolveCommit(body.hash);
        const text = await out(['diff', ...PATCH_DIFF_FLAGS, '-M', await baseOf(hash), hash, '--', ...filePathspec(body.path, body.orig)]);
        let patch;
        if (body.index === undefined) {
          if (splitHunks(text).hunks.length === 0) throw new HttpError(409, 'This change has no text hunks to reverse (binary or empty)');
          patch = text;
        } else {
          const { index, id } = hunkRef(body);
          patch = hunkPatch(text, index, id);
          if (!patch) throw new HttpError(409, STALE);
        }
        const res = await run([...APPLY, '-R', '-'], { input: patch, raw: true });
        if (res.code !== 0) throw new HttpError(409, 'This change no longer applies cleanly to the current files.');
        return ok;
      }),

    'POST /api/hunk': ({ body }) =>
      exclusive(async () => {
        const path = safePath(body.path);
        const allowed = { unstaged: ['stage', 'discard'], staged: ['unstage'] }[body.area];
        if (!allowed?.includes(body.action)) throw new HttpError(400, 'Use stage or discard on unstaged hunks, unstage on staged hunks');
        if (body.action === 'discard') requireConfirm(body);
        const { index, id } = hunkRef(body);
        const text = await out(workingDiffArgs(body.area, path), { ok: [0, 1] });
        const patch = hunkPatch(text, index, id);
        if (!patch) throw new HttpError(409, STALE);
        const args = {
          stage: [...APPLY, '--cached', '-'],
          unstage: [...APPLY, '--cached', '-R', '-'],
          discard: [...APPLY, '-R', '-'],
        }[body.action];
        const res = await run(args, { input: patch, raw: true });
        if (res.code !== 0) throw new HttpError(409, STALE);
        return ok;
      }),

    'POST /api/operation': ({ body }) =>
      exclusive(async () => {
        const active = (await detectOperations(repo)).find((op) => Object.hasOwn(OPERATION_COMMANDS, op.kind));
        if (!active) throw new HttpError(409, 'No merge, rebase, cherry-pick or revert is in progress');
        const commands = { ...OPERATION_COMMANDS[active.kind], ...(active.kind === 'rebase' ? { 'amend-continue': null } : {}) };
        if (typeof body.action !== 'string' || !Object.hasOwn(commands, body.action)) {
          throw new HttpError(400, `Use ${Object.keys(commands).join(', ')} for a ${active.kind}`);
        }
        if (body.action === 'abort' || body.action === 'skip') requireConfirm(body);
        const env = active.kind === 'rebase' ? await rebaseEditorEnv(repo) : undefined;
        try {
          if (body.action === 'amend-continue') {
            if (!(await detectEditStop(repo))) throw new HttpError(409, 'The rebase is not stopped at a commit to edit');
            const staged = await run(['diff', '--cached', '--quiet'], { ok: [0, 1] });
            if (staged.code === 1) await run(['commit', '--amend', '--no-edit']);
            await run(['rebase', '--continue'], { env, timeout: 10 * 60_000 });
          } else {
            await run(commands[body.action], { env, timeout: 10 * 60_000 });
          }
        } finally {
          await clearPlanIfFinished(repo);
        }
        return { ok: true, operation: active.kind };
      }),

    'POST /api/resolve': ({ body }) =>
      exclusive(async () => {
        const path = safePath(body.path);
        if (body.side !== 'ours' && body.side !== 'theirs') throw new HttpError(400, 'side must be ours or theirs');
        const conflicted = (await out(['diff', '--name-only', '--diff-filter=U', '-z'])).split('\0');
        if (!conflicted.includes(path)) throw new HttpError(409, `${path} has no unresolved conflict`);
        await run(['checkout', `--${body.side}`, '--', path]);
        await run(['add', '--', path]);
        return ok;
      }),

    'POST /api/remote-branch/checkout': ({ body }) =>
      exclusive(async () => {
        const name = safeBranchName(body.name);
        const exists = await run(['rev-parse', '--verify', '--quiet', `refs/remotes/${name}`], { ok: [0, 1] });
        if (exists.code !== 0) throw new HttpError(404, 'Remote branch not found');
        return switchBranch(body, name, ['switch', '--track', name]);
      }),
  };
}
