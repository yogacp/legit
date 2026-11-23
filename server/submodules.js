import { networkEnv } from './jobs.js';
import { parseCloneUrl } from './clone.js';
import { redact } from './git.js';
import { HttpError, requireConfirm, safeBranchName, safePath } from './validate.js';

const STATES = { ' ': 'ok', '+': 'modified', '-': 'new', U: 'conflict' };
const STATUS_LINE = /^([ +\-U])([0-9a-f]{40}) (.+?)(?: \((.*)\))?$/;
const CONFIG_LINE = /^submodule\.(.+)\.(path|url|branch) (.*)$/;

export function parseSubmoduleStatus(raw) {
  return raw
    .split('\n')
    .map((line) => STATUS_LINE.exec(line))
    .filter(Boolean)
    .map(([, flag, hash, path, describe]) => ({ path, hash, state: STATES[flag], describe: describe ?? '' }));
}

export function parseGitmodules(raw) {
  const byPath = new Map();
  const names = new Map();
  for (const line of raw.split('\n')) {
    const match = CONFIG_LINE.exec(line);
    if (!match) continue;
    const [, name, key, value] = match;
    const entry = names.get(name) ?? { name };
    entry[key] = value;
    names.set(name, entry);
  }
  for (const entry of names.values()) if (entry.path) byPath.set(entry.path, entry);
  return byPath;
}

export function submoduleRoutes({ repo, run, out, exclusive, runner, protocols }) {
  async function list() {
    const status = parseSubmoduleStatus(await out(['submodule', 'status']));
    const config = parseGitmodules((await run(['config', '-f', '.gitmodules', '--get-regexp', '^submodule\\..*\\.(path|url|branch)$'], { ok: [0, 1, 128] })).stdout);
    return status.map((s) => {
      const known = config.get(s.path);
      return { ...s, name: known?.name ?? s.path, url: redact(known?.url ?? ''), branch: known?.branch ?? '' };
    });
  }

  function startJob(kind, args, meta) {
    if (!runner) throw new HttpError(500, 'Background jobs are not available');
    if (runner.status().status === 'running') throw new HttpError(409, 'Another git job is already running');
    return { ...runner.start({ kind, args, cwd: repo, env: networkEnv(protocols), meta, scope: repo }), here: true };
  }

  return {
    'GET /api/submodules': async () => ({ submodules: await list() }),

    // Cloning takes a while and uses the network, so it is a background job like clone and fetch
    'POST /api/submodule/add': ({ body }) =>
      exclusive(async () => {
        const { url } = parseCloneUrl(body.url, protocols);
        const path = safePath(body.path).replace(/\/+$/, '');
        if (path === '' || path === '.git' || path.startsWith('.git/')) throw new HttpError(400, 'Choose a folder name inside the repository');
        const exists = await run(['ls-files', '--error-unmatch', '--', path], { ok: [0, 1] });
        if (exists.code === 0) throw new HttpError(409, `${path} is already part of the repository`);
        const branch = body.branch === undefined || body.branch === '' ? null : safeBranchName(body.branch);
        return startJob('submodule-add', ['submodule', 'add', ...(branch ? ['-b', branch] : []), '--', url, path], { path });
      }),

    'POST /api/submodule/update': ({ body }) =>
      exclusive(async () => {
        let only = [];
        if (body.path !== undefined) {
          const path = safePath(body.path);
          if (!(await list()).some((s) => s.path === path)) throw new HttpError(404, 'Submodule not found');
          only = ['--', path];
        }
        return startJob('submodule-update', ['submodule', 'update', '--init', '--recursive', ...only], {});
      }),

    // Deinit, then remove the entry and the folder; the removal is staged, and the clone stays in .git/modules
    'POST /api/submodule/remove': ({ body }) =>
      exclusive(async () => {
        requireConfirm(body);
        const path = safePath(body.path);
        if (!(await list()).some((s) => s.path === path)) throw new HttpError(404, 'Submodule not found');
        await run(['submodule', 'deinit', '-f', '--', path]);
        await run(['rm', '-f', '--', path]);
        return { ok: true };
      }),
  };
}
