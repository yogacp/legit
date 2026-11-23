import { actionRoutes } from './actions.js';
import { aiRoutes } from './ai.js';
import { blameRoutes } from './blame.js';
import { branchRoutes } from './branches.js';
import { lfsRoutes } from './lfs.js';
import { git } from './git.js';
import { gitflowRoutes } from './gitflow.js';
import { historyRoutes } from './history.js';
import { detectEditStop, detectOperations } from './operation.js';
import { openRoutes } from './open.js';
import { patchRoutes } from './patch-apply.js';
import { repoSettingsRoutes } from './repo-settings.js';
import { trackingRoutes } from './tracking.js';
import { rebaseRoutes } from './rebase.js';
import { parseBranches, parseLog, parseStash, parseStatus } from './parse.js';
import { cap, withHunks, workingDiffArgs } from './patch.js';
import { submoduleRoutes } from './submodules.js';
import { subtreeRoutes } from './subtrees.js';
import { syncRoutes } from './sync.js';
import { realOrNull, worktreeRoutes } from './worktree.js';
import { HttpError, one, requireConfirm, safeBranchName, safeHash, safePath, safeStash } from './validate.js';

const SWITCH_PREPARE = ['stash', 'commit'];
const MAX_COMMITS = 200;
const BLOCKING_OPERATIONS = ['merge', 'rebase', 'cherry-pick', 'revert'];
// With literal pathspecs, git's internal ":/" clean after "stash -u" matches nothing and leaves untracked files behind.
// Safe for every stash push here: none of them takes paths.
const STASH_ENV = { GIT_LITERAL_PATHSPECS: '0' };
const LOG_FORMAT = '--format=%H%x1f%h%x1f%an%x1f%ar%x1f%D%x1f%s%x1e';
const BRANCH_FORMAT =
  '--format=%(HEAD)%00%(refname:short)%00%(objectname:short)%00%(upstream:short)%00%(upstream:track)%00%(contents:subject)%00%(committerdate:relative)%00%(objectname)';

function pathList(body) {
  const { paths } = body;
  if (!Array.isArray(paths) || paths.length === 0 || paths.length > 5000) {
    throw new HttpError(400, 'paths must be a non-empty array');
  }
  return paths.map(safePath);
}

export function createRoutes(repo, { runner = null, protocols = ['https', 'ssh'], workspace = null, agentLogs = null, hook = null, opener = null, canOpen = false, settings = null, hosted = null, askpass = null, log = () => {} } = {}) {
  const run = (args, options) => git(repo, args, options);
  const out = async (args, options) => (await run(args, options)).stdout;

  let tail = Promise.resolve();
  const exclusive = (fn) => {
    const result = tail.then(fn);
    tail = result.catch(() => {});
    return result;
  };

  const hasCommits = async () => (await run(['rev-parse', '--verify', '--quiet', 'HEAD'], { ok: [0, 1] })).code === 0;
  const branchRef = (name) => `refs/heads/${safeBranchName(name)}`;
  async function checkRefName(kind, name) {
    safeBranchName(name);
    const valid = await run(['check-ref-format', `refs/${kind}/${name}`], { ok: [0, 1] });
    if (valid.code !== 0) throw new HttpError(400, `"${name}" is not a valid ${kind === 'tags' ? 'tag' : 'branch'} name`);
    return name;
  }
  const currentBranch = async () => {
    const head = await run(['symbolic-ref', '-q', '--short', 'HEAD'], { ok: [0, 1] });
    return head.code === 0 ? head.stdout.trim() : null;
  };

  async function resolveCommit(value) {
    const hash = safeHash(value);
    const res = await run(['rev-parse', '--verify', '--quiet', `${hash}^{commit}`], { ok: [0, 1] });
    if (res.code !== 0) throw new HttpError(404, 'Commit not found');
    return res.stdout.trim();
  }

  let emptyTree = null;
  async function parentsOf(hash) {
    return (await out(['rev-list', '--parents', '-n1', hash])).trim().split(' ').slice(1);
  }
  async function baseOf(hash) {
    const parents = await parentsOf(hash);
    if (parents.length > 0) return parents[0];
    emptyTree ??= (await run(['hash-object', '-t', 'tree', '--stdin'], { input: '' })).stdout.trim();
    return emptyTree;
  }

  // Switching never carries uncommitted changes to another branch: the caller stashes or commits them first
  async function switchBranch(body, target, switchArgs) {
    const prepare = body.prepare ?? null;
    if (prepare !== null && !SWITCH_PREPARE.includes(prepare)) throw new HttpError(400, 'prepare must be stash or commit');
    const message = typeof body.message === 'string' ? body.message.trim() : '';
    if (prepare === 'commit' && (message === '' || message.length > 20_000)) throw new HttpError(400, 'Commit message is required');

    const active = (await detectOperations(repo)).find((op) => BLOCKING_OPERATIONS.includes(op.kind));
    if (active) throw new HttpError(409, `Finish or abort the ${active.kind} before switching branches`);

    const changed = (await out(['status', '--porcelain', '--untracked-files=all'])).split('\n').filter(Boolean).length;
    let note = null;
    if (changed > 0 && prepare === null) {
      throw new HttpError(409, `${changed} uncommitted ${changed === 1 ? 'change' : 'changes'}. Stash or commit them before switching.`, { code: 'dirty', changed });
    }
    if (changed > 0 && prepare === 'stash') {
      await run(['stash', 'push', '--include-untracked', '-m', `Legit: before switching to ${target}`], { env: STASH_ENV });
      note = 'Your changes are in stash@{0}';
    }
    if (changed > 0 && prepare === 'commit') {
      await run(['add', '-A']);
      await run(['commit', '-F', '-'], { input: `${message}\n` });
      note = `Your changes were committed as ${(await out(['rev-parse', '--short', 'HEAD'])).trim()}`;
    }

    try {
      await run(switchArgs);
    } catch (error) {
      const used = /(?:already used by worktree|already checked out) at '(.+)'/.exec(error.message ?? '');
      if (used) {
        const real = realOrNull(used[1]);
        const worktree = real && workspace ? workspace.nameFor(real) : null;
        throw new HttpError(409, `${target} is checked out in another worktree.${note ? ` ${note}.` : ''}`, { code: 'worktree', worktree });
      }
      if (note) throw new HttpError(error.status ?? 409, `${error.message} ${note}.`);
      throw error;
    }
    return { ok: true, note };
  }

  // Oldest first by ancestry: walk only from the commits down to their common base, so long histories stay cheap
  async function historyOrder(hashes) {
    const unique = [...new Set(hashes)];
    if (unique.length < 2) return unique;
    const wanted = new Set(unique);
    const base = await run(['merge-base', '--octopus', ...unique], { ok: [0, 1] });
    let newestFirst;
    if (base.code === 0) {
      const baseHash = base.stdout.trim();
      newestFirst = (await out(['rev-list', '--topo-order', ...unique, '--not', baseHash])).split('\n').filter((h) => wanted.has(h));
      if (wanted.has(baseHash)) newestFirst.push(baseHash);
    } else {
      // No common ancestor (unrelated histories): fall back to commit date
      newestFirst = (await out(['rev-list', '--no-walk=sorted', ...unique])).split('\n').filter(Boolean);
    }
    return newestFirst.reverse();
  }

  // One hash (hash) or several (hashes, at most MAX_COMMITS), each resolved to a full commit hash, oldest first
  async function commitList(hash, hashes) {
    if (hashes === undefined) return [await resolveCommit(hash)];
    if (!Array.isArray(hashes) || hashes.length === 0 || hashes.length > MAX_COMMITS) {
      throw new HttpError(400, `hashes must list 1 to ${MAX_COMMITS} commits`);
    }
    const resolved = [];
    for (const value of hashes) resolved.push(await resolveCommit(value));
    return historyOrder(resolved);
  }

  const ctx = { repo, run, out, exclusive, hasCommits, branchRef, checkRefName, currentBranch, resolveCommit, commitList, parentsOf, baseOf, switchBranch, runner, protocols, workspace, agentLogs, hook, opener, canOpen, settings, hosted, askpass, log };

  return {
    'GET /api/status': async () => {
      const status = parseStatus(await out(['status', '--porcelain=v2', '-z', '--branch', '--untracked-files=all']));
      const operations = await detectOperations(repo);
      const editStop = operations.some((op) => op.kind === 'rebase') ? await detectEditStop(repo) : null;
      return { ...status, operations: operations.map((op) => op.kind), editStop };
    },

    'GET /api/diff': async ({ query }) => {
      const path = safePath(one(query, 'path'));
      const area = one(query, 'area');
      const text = await out(workingDiffArgs(area, path), { ok: [0, 1] });
      return area === 'untracked' ? { ...cap(text), hunks: [] } : withHunks(text);
    },

    'GET /api/branches': async () =>
      parseBranches(await out(['for-each-ref', '--sort=-committerdate', BRANCH_FORMAT, 'refs/heads'])),

    'GET /api/log': async ({ query }) => {
      if (!(await hasCommits())) return [];
      const requested = Number(query.get('n') ?? 200);
      const count = Number.isInteger(requested) ? Math.min(Math.max(requested, 1), 1000) : 200;
      return parseLog(await out(['log', '--no-color', `-n${count}`, LOG_FORMAT]));
    },

    'GET /api/commit': async ({ query }) => {
      const hash = safeHash(one(query, 'hash'));
      return cap(await out(['show', '--no-color', '--no-ext-diff', '--patch-with-stat', hash, '--']));
    },

    'GET /api/stashes': async () => parseStash(await out(['stash', 'list', '--format=%gd%x1f%s%x1f%cr'])),

    'GET /api/stash': async ({ query }) => {
      const ref = safeStash(one(query, 'ref'));
      return cap(await out(['stash', 'show', '--patch', '--include-untracked', '--no-color', ref]));
    },

    'POST /api/stage': ({ body }) =>
      exclusive(async () => {
        await run(['add', '--', ...pathList(body)]);
        return { ok: true };
      }),

    'POST /api/unstage': ({ body }) =>
      exclusive(async () => {
        const paths = pathList(body);
        const args = (await hasCommits())
          ? ['restore', '--staged', '--', ...paths]
          : ['rm', '--cached', '-r', '-q', '--', ...paths];
        await run(args);
        return { ok: true };
      }),

    'POST /api/discard': ({ body }) =>
      exclusive(async () => {
        requireConfirm(body);
        const paths = pathList(body);
        await run(body.untracked === true ? ['clean', '-f', '--', ...paths] : ['restore', '--', ...paths]);
        return { ok: true };
      }),

    'POST /api/commit': ({ body }) =>
      exclusive(async () => {
        const message = typeof body.message === 'string' ? body.message.trim() : '';
        if (message === '' || message.length > 20_000) throw new HttpError(400, 'Commit message is required');
        if (body.paths === undefined) {
          await run(['commit', '-F', '-'], { input: `${message}\n` });
          return { ok: true };
        }
        // Only the chosen files, with their whole current content; other staged changes stay staged
        const paths = pathList(body);
        const files = new Map(parseStatus(await out(['status', '--porcelain=v2', '-z', '--untracked-files=all'])).files.map((f) => [f.path, f]));
        const unknown = paths.find((p) => !files.has(p));
        if (unknown) throw new HttpError(409, `${unknown} has no changes to commit`);
        const conflicted = paths.find((p) => files.get(p).conflict);
        if (conflicted) throw new HttpError(409, `Resolve the conflict in ${conflicted} first`);
        const untracked = paths.filter((p) => files.get(p).untracked);
        if (untracked.length > 0) await run(['add', '--', ...untracked]);
        const withOldNames = [...new Set(paths.flatMap((p) => [p, files.get(p).orig].filter(Boolean)))];
        await run(['commit', '-F', '-', '--only', '--', ...withOldNames], { input: `${message}\n` });
        return { ok: true, committed: paths.length };
      }),

    'POST /api/checkout': ({ body }) =>
      exclusive(async () => {
        const ref = branchRef(body.branch);
        const exists = await run(['rev-parse', '--verify', '--quiet', ref], { ok: [0, 1] });
        if (exists.code !== 0) throw new HttpError(404, 'Branch not found');
        return switchBranch(body, body.branch, ['switch', body.branch]);
      }),

    'POST /api/branch': ({ body }) =>
      exclusive(async () => {
        const name = await checkRefName('heads', body.name);
        await run(['switch', '-c', name]);
        return { ok: true };
      }),

    'POST /api/stash/push': ({ body }) =>
      exclusive(async () => {
        const message = typeof body.message === 'string' ? body.message.trim().slice(0, 200) : '';
        const args = ['stash', 'push', '--include-untracked', ...(message ? ['-m', message] : [])];
        const result = await out(args, { env: STASH_ENV });
        if (/No local changes to save/.test(result)) throw new HttpError(409, 'No local changes to save');
        return { ok: true };
      }),

    'POST /api/stash/pop': ({ body }) =>
      exclusive(async () => {
        await run(['stash', 'pop', safeStash(body.ref)]);
        return { ok: true };
      }),

    'POST /api/stash/drop': ({ body }) =>
      exclusive(async () => {
        requireConfirm(body);
        await run(['stash', 'drop', safeStash(body.ref)]);
        return { ok: true };
      }),

    ...historyRoutes(ctx),
    ...actionRoutes(ctx),
    ...syncRoutes(ctx),
    ...rebaseRoutes(ctx),
    ...branchRoutes(ctx),
    ...blameRoutes(ctx),
    ...patchRoutes(ctx),
    ...submoduleRoutes(ctx),
    ...subtreeRoutes(ctx),
    ...lfsRoutes(ctx),
    ...gitflowRoutes(ctx),
    ...openRoutes(ctx),
    ...repoSettingsRoutes(ctx),
    ...trackingRoutes(ctx),
    ...worktreeRoutes(ctx),
    ...aiRoutes(ctx),
  };
}
