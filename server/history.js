import { spawn } from 'node:child_process';
import { basename } from 'node:path';
import { gitEnv } from './git.js';
import { parseCommitMeta, parseHistory, parseNameStatus, parseRemoteBranches, parseTags } from './parse.js';
import { PATCH_DIFF_FLAGS, withHunks } from './patch.js';
import { HttpError, one, safePath } from './validate.js';

const HISTORY_FORMAT = '--format=%H%x1f%P%x1f%an%x1f%ae%x1f%at%x1f%D%x1f%s%x1e';
const META_FORMAT = '--format=%H%x00%P%x00%an%x00%ae%x00%aI%x00%cn%x00%ce%x00%cI%x00%B';
const TAG_FORMAT = '--format=%(refname:strip=2)%00%(objectname)%00%(*objectname)%00%(contents:subject)%00%(creatordate:relative)';
const REMOTE_FORMAT = '--format=%(refname)%00%(objectname)%00%(symref)%00%(committerdate:relative)';

function intParam(query, name, fallback, min, max) {
  if (!query.has(name)) return fallback;
  const value = Number(one(query, name));
  if (!Number.isInteger(value) || value < min || value > max) throw new HttpError(400, `${name} must be an integer from ${min} to ${max}`);
  return value;
}

export function filePathspec(path, orig) {
  const target = safePath(path);
  const source = orig === undefined || orig === null || orig === '' ? null : safePath(orig);
  return source && source !== target ? [source, target] : [target];
}

export function historyRoutes({ repo, out, hasCommits, resolveCommit, commitList, baseOf }) {
  const fileArgs = (query) => filePathspec(one(query, 'path'), query.has('orig') ? one(query, 'orig') : null);

  return {
    'GET /api/history': async ({ query }) => {
      if (!(await hasCommits())) return { commits: [], hasMore: false };
      const scope = query.has('scope') ? one(query, 'scope') : 'all';
      if (scope !== 'all' && scope !== 'current') throw new HttpError(400, 'scope must be all or current');
      const remotes = query.has('remotes') ? one(query, 'remotes') === '1' : true;
      const skip = intParam(query, 'skip', 0, 0, 1_000_000);
      const limit = intParam(query, 'limit', 300, 1, 1000);
      const refs = scope === 'current' ? ['HEAD'] : ['--branches', '--tags', ...(remotes ? ['--remotes'] : []), 'HEAD'];
      const raw = await out(['log', '--no-color', '--date-order', '--decorate=full', HISTORY_FORMAT, `--skip=${skip}`, `-n${limit + 1}`, ...refs, '--']);
      const commits = parseHistory(raw);
      return { commits: commits.slice(0, limit), hasMore: commits.length > limit };
    },

    'GET /api/commit/details': async ({ query }) => {
      const hash = await resolveCommit(one(query, 'hash'));
      const meta = parseCommitMeta(await out(['show', '-s', '--no-color', META_FORMAT, hash, '--']));
      const base = await baseOf(hash);
      const files = parseNameStatus(await out(['diff-tree', '--no-commit-id', '-r', '-M', '--name-status', '-z', base, hash]));
      return { ...meta, files };
    },

    'GET /api/commit/file': async ({ query }) => {
      const hash = await resolveCommit(one(query, 'hash'));
      const base = await baseOf(hash);
      return withHunks(await out(['diff', ...PATCH_DIFF_FLAGS, '-M', base, hash, '--', ...fileArgs(query)]));
    },

    'GET /api/tags': async () => parseTags(await out(['for-each-ref', '--sort=-creatordate', TAG_FORMAT, 'refs/tags'])),

    'GET /api/remotes': async () => ({
      remotes: (await out(['remote'])).split('\n').filter(Boolean),
      branches: parseRemoteBranches(await out(['for-each-ref', '--sort=-committerdate', REMOTE_FORMAT, 'refs/remotes'])),
    }),

    // Several hash parameters give one mailbox with a patch per commit, oldest first, which git am applies in one go
    'GET /api/commit/patch': async ({ query }) => {
      const values = query.getAll('hash');
      const hashes = values.length > 1 ? await commitList(undefined, values) : [await resolveCommit(one(query, 'hash'))];
      const patches = [];
      for (const hash of hashes) patches.push(await out(['format-patch', '-1', '--stdout', '--no-color', hash], { max: 50 * 1024 * 1024 }));
      const filename = hashes.length > 1 ? `${hashes.length}-commits.patch` : `${hashes[0].slice(0, 7)}.patch`;
      return { download: { filename, type: 'text/x-diff; charset=utf-8', body: patches.join('') } };
    },

    'GET /api/commit/archive': async ({ query }) => {
      const hash = await resolveCommit(one(query, 'hash'));
      const name = `${basename(repo)}-${hash.slice(0, 7)}`;
      return {
        download: {
          filename: `${name}.zip`,
          type: 'application/zip',
          stream: () =>
            spawn('git', ['archive', '--format=zip', `--prefix=${name}/`, hash], {
              cwd: repo,
              env: gitEnv(),
              stdio: ['ignore', 'pipe', 'ignore'],
              windowsHide: true,
            }),
        },
      };
    },
  };
}
