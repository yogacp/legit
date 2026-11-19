import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PROJECT_DIR } from './config.js';
import { detectEditStop, detectOperations, gitPath } from './operation.js';
import { buildRebasePlan, MAX_REBASE_COMMITS, shellQuote } from './rebase-plan.js';
import { HttpError, one, requireConfirm } from './validate.js';

const EDITOR_SCRIPT = join(PROJECT_DIR, 'scripts', 'rebase-editor.js');
const PLAN_NAME = 'lazygit-ui-rebase.json';
const REBASE_TIMEOUT = 10 * 60_000;

const editorCommand = (mode) => `${shellQuote(process.execPath)} ${shellQuote(EDITOR_SCRIPT)} ${mode}`;

export async function planFile(repo) {
  return gitPath(repo, PLAN_NAME);
}

// Continue and skip must keep feeding planned messages to git; without a plan git keeps its own text
export async function rebaseEditorEnv(repo) {
  const path = await planFile(repo);
  if (!path || !existsSync(path)) return undefined;
  return { GIT_EDITOR: editorCommand('message'), LAZYGIT_UI_REBASE_PLAN: path };
}

export async function clearPlanIfFinished(repo) {
  const ops = await detectOperations(repo);
  if (ops.some((op) => op.kind === 'rebase')) return;
  const path = await planFile(repo);
  if (path) rmSync(path, { force: true });
}

export function rebaseRoutes({ repo, run, out, exclusive, currentBranch, resolveCommit }) {
  async function rangeOf(base) {
    const hash = await resolveCommit(base);
    const branch = await currentBranch();
    if (!branch) throw new HttpError(409, 'Check out a branch first (HEAD is detached)');
    const ancestor = await run(['merge-base', '--is-ancestor', hash, 'HEAD'], { ok: [0, 1] });
    if (ancestor.code !== 0) throw new HttpError(409, `This commit is not part of ${branch}`);
    const range = (await out(['rev-list', '--reverse', `${hash}..HEAD`])).split('\n').filter(Boolean);
    if (range.length === 0) throw new HttpError(409, 'There are no commits after this one to rebase');
    if (range.length > MAX_REBASE_COMMITS) throw new HttpError(409, `Interactive rebase is limited to ${MAX_REBASE_COMMITS} commits here`);
    const merges = (await out(['rev-list', '--merges', `${hash}..HEAD`])).split('\n').filter(Boolean);
    return { hash, branch, range, merges };
  }

  const isDirty = async () => (await out(['status', '--porcelain', '--untracked-files=no'])).trim() !== '';

  return {
    'GET /api/rebase/plan': async ({ query }) => {
      const { hash, branch, range, merges } = await rangeOf(one(query, 'base'));
      const raw = await out(['log', '--reverse', '--no-color', '--format=%H%x00%h%x00%an%x00%ar%x00%B%x1e', `${hash}..HEAD`]);
      const unpushed = new Set((await out(['rev-list', `${hash}..HEAD`, '--not', '--remotes'])).split('\n').filter(Boolean));
      const hasRemotes = (await out(['remote'])).trim() !== '';
      const commits = raw
        .split('\x1e')
        .map((chunk) => chunk.replace(/^\n/, ''))
        .filter(Boolean)
        .map((chunk) => {
          const [full, short, author, date, ...body] = chunk.split('\0');
          const message = body.join('\0').replace(/\s+$/, '');
          return { hash: full, short, author, date, subject: message.split('\n')[0], message, pushed: hasRemotes && !unpushed.has(full) };
        });
      const base = (await out(['log', '-1', '--format=%s', hash])).trim();
      return {
        branch,
        base: { hash, subject: base },
        commits,
        merges: merges.length,
        dirty: await isDirty(),
        busy: (await detectOperations(repo)).length > 0,
        count: range.length,
      };
    },

    'POST /api/rebase': ({ body }) =>
      exclusive(async () => {
        requireConfirm(body);
        if ((await detectOperations(repo)).length > 0) throw new HttpError(409, 'Finish or abort the operation in progress first');
        const { hash, range, merges } = await rangeOf(body.base);
        if (merges.length > 0) throw new HttpError(409, 'This range contains merge commits, which interactive rebase here does not rewrite');
        if (await isDirty()) throw new HttpError(409, 'Commit or stash your changes before an interactive rebase');
        const { todo, messages } = buildRebasePlan(range, body.steps);

        const path = await planFile(repo);
        const doneFile = await gitPath(repo, 'rebase-merge/done');
        if (!path || !doneFile) throw new HttpError(500, 'Could not locate the git directory');
        writeFileSync(path, JSON.stringify({ todo, messages, doneFile, base: hash }), { mode: 0o600 });

        const res = await run(['rebase', '-i', hash], {
          raw: true,
          timeout: REBASE_TIMEOUT,
          env: {
            GIT_SEQUENCE_EDITOR: editorCommand('todo'),
            GIT_EDITOR: editorCommand('message'),
            LAZYGIT_UI_REBASE_PLAN: path,
          },
        });

        const stillRebasing = (await detectOperations(repo)).some((op) => op.kind === 'rebase');
        if (!stillRebasing) {
          rmSync(path, { force: true });
          if (res.code !== 0) {
            const detail = (res.stderr.trim() || res.stdout.trim()).split('\n').slice(0, 3).join('\n');
            throw new HttpError(409, detail || 'The rebase did not start');
          }
          return { ok: true, stopped: null };
        }
        return { ok: true, stopped: (await detectEditStop(repo)) ? 'edit' : 'conflict' };
      }),
  };
}
