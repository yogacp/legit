import { basename } from 'node:path';
import { git } from './git.js';
import { parseBranches, parseLog, parseStash, parseStatus } from './parse.js';
import { HttpError, safeBranchName, safeHash, safePath, safeStash } from './validate.js';

const MAX_DIFF_CHARS = 500_000;
const LOG_FORMAT = '--format=%H%x1f%h%x1f%an%x1f%ar%x1f%D%x1f%s%x1e';
const BRANCH_FORMAT =
  '--format=%(HEAD)%00%(refname:short)%00%(objectname:short)%00%(upstream:short)%00%(upstream:track)%00%(contents:subject)%00%(committerdate:relative)';

const cap = (text) =>
  text.length > MAX_DIFF_CHARS
    ? { text: text.slice(0, MAX_DIFF_CHARS), truncated: true }
    : { text, truncated: false };

function one(query, name) {
  const values = query.getAll(name);
  if (values.length !== 1) throw new HttpError(400, `Query parameter "${name}" must appear exactly once`);
  return values[0];
}

function pathList(body) {
  const { paths } = body;
  if (!Array.isArray(paths) || paths.length === 0 || paths.length > 5000) {
    throw new HttpError(400, 'paths must be a non-empty array');
  }
  return paths.map(safePath);
}

function requireConfirm(body) {
  if (body.confirm !== true) throw new HttpError(400, 'This action requires confirm: true');
}

export function createRoutes(repo, version = '0.1.0') {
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

  return {
    'GET /api/meta': async () => ({ name: basename(repo), version }),

    'GET /api/status': async () =>
      parseStatus(await out(['status', '--porcelain=v2', '-z', '--branch', '--untracked-files=all'])),

    'GET /api/diff': async ({ query }) => {
      const path = safePath(one(query, 'path'));
      const area = one(query, 'area');
      const base = ['--no-color', '--no-ext-diff'];
      const commands = {
        staged: ['diff', '--cached', ...base, '--', path],
        unstaged: ['diff', ...base, '--', path],
        untracked: ['diff', '--no-index', ...base, '--', '/dev/null', path],
      };
      if (!Object.hasOwn(commands, area)) throw new HttpError(400, 'area must be staged, unstaged or untracked');
      return cap(await out(commands[area], { ok: [0, 1] }));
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
        await run(['commit', '-F', '-'], { input: `${message}\n` });
        return { ok: true };
      }),

    'POST /api/checkout': ({ body }) =>
      exclusive(async () => {
        const ref = branchRef(body.branch);
        const exists = await run(['rev-parse', '--verify', '--quiet', ref], { ok: [0, 1] });
        if (exists.code !== 0) throw new HttpError(404, 'Branch not found');
        await run(['switch', body.branch]);
        return { ok: true };
      }),

    'POST /api/branch': ({ body }) =>
      exclusive(async () => {
        const ref = branchRef(body.name);
        await run(['check-ref-format', ref]);
        await run(['switch', '-c', body.name]);
        return { ok: true };
      }),

    'POST /api/stash/push': ({ body }) =>
      exclusive(async () => {
        const message = typeof body.message === 'string' ? body.message.trim().slice(0, 200) : '';
        const args = ['stash', 'push', '--include-untracked', ...(message ? ['-m', message] : [])];
        const result = await out(args);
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
  };
}
