import { accountJob, httpsAuthority } from './account-auth.js';
import { networkEnv } from './jobs.js';
import { parseCloneUrl } from './clone.js';
import { HttpError, safePath } from './validate.js';

const REF = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/;
const SECTION = 'legitsubtree';

export function parseSubtreeDirs(raw) {
  const dirs = [];
  for (const entry of raw.split('\x1e')) {
    const match = /^git-subtree-dir: (.+)$/m.exec(entry);
    const dir = match?.[1].trim().replace(/\/+$/, '');
    if (dir && !dirs.includes(dir)) dirs.push(dir);
  }
  return dirs;
}

export function subtreeRoutes({ repo, run, out, exclusive, runner, protocols, hosted = null, askpass = null, log = () => {} }) {
  // Without arguments git subtree prints its usage (on standard output); a git without it says it is not a command
  async function available() {
    const res = await run(['subtree'], { ok: [0, 1, 129], raw: true });
    return /usage: git subtree/.test(`${res.stdout}${res.stderr}`);
  }

  async function remembered(prefix, key) {
    const res = await run(['config', '--local', '--get', `${SECTION}.${prefix}.${key}`], { ok: [0, 1] });
    return res.code === 0 ? res.stdout.trim() : '';
  }

  // The folders git subtree made, found from the commits it leaves, that still exist
  async function list() {
    const log = await out(['log', '--grep=^git-subtree-dir:', '--format=%B%x1e']);
    const found = [];
    for (const prefix of parseSubtreeDirs(log)) {
      if ((await run(['cat-file', '-e', `HEAD:${prefix}`], { ok: [0, 128], raw: true })).code !== 0) continue;
      found.push({ prefix, url: await remembered(prefix, 'url'), ref: await remembered(prefix, 'ref') });
    }
    return found;
  }

  async function start(action, body) {
    if (!runner) throw new HttpError(500, 'Background jobs are not available');
    if (runner.status().status === 'running') throw new HttpError(409, 'Another git job is already running');
    if (!(await available())) throw new HttpError(409, 'This git has no subtree command');
    const prefix = safePath(body.prefix).replace(/\/+$/, '');
    if (prefix === '' || prefix === '.git' || prefix.startsWith('.git/')) throw new HttpError(400, 'Choose a folder inside the repository');
    const url = parseCloneUrl(body.url, protocols).url;
    if (typeof body.ref !== 'string' || !REF.test(body.ref) || body.ref.includes('..')) throw new HttpError(400, 'Name a branch or tag of the other repository');
    const known = (await list()).some((s) => s.prefix === prefix);
    const exists = (await run(['cat-file', '-e', `HEAD:${prefix}`], { ok: [0, 128], raw: true })).code === 0;
    if (action === 'add' && exists) throw new HttpError(409, `${prefix} already exists in the repository`);
    if (action !== 'add' && !known) throw new HttpError(404, `${prefix} was not added with git subtree`);
    if (action !== 'push' && (await out(['status', '--porcelain', '--untracked-files=no'])).trim() !== '') {
      throw new HttpError(409, 'Commit or stash your changes first; git subtree needs a clean working copy');
    }
    const squash = body.squash === true && action !== 'push' ? ['--squash'] : [];
    // git subtree runs a few git commands (fetch, then merge or push) that may each ask for a login
    const kind = `subtree-${action}`;
    const account = accountJob({ hosted, askpass, baseEnv: networkEnv(protocols), targets: [{ authority: httpsAuthority(url), count: 2 }], useAccount: body.useAccount, kind, write: action === 'push', log });
    const job = await account.start(runner, {
      kind,
      args: ['subtree', action, `--prefix=${prefix}`, ...squash, url, body.ref],
      cwd: repo,
      meta: { prefix },
      scope: repo,
      onFinish: (status) => {
        if (status === 'done') {
          run(['config', '--local', `${SECTION}.${prefix}.url`, url]).then(() => run(['config', '--local', `${SECTION}.${prefix}.ref`, body.ref])).catch(() => {});
        }
      },
    });
    return { ...job, here: true };
  }

  return {
    'GET /api/subtrees': async () => ({ available: await available(), subtrees: (await available()) ? await list() : [] }),
    'POST /api/subtree/add': ({ body }) => exclusive(() => start('add', body)),
    'POST /api/subtree/pull': ({ body }) => exclusive(() => start('pull', body)),
    'POST /api/subtree/push': ({ body }) => exclusive(() => start('push', body)),
  };
}
