import { detectOperations } from './operation.js';
import { HttpError } from './validate.js';

const TYPES = ['feature', 'release', 'hotfix'];
const PREFIX = /^[A-Za-z0-9._-]+\/$/;
const NAME = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,100}$/;
const VERSION_TAG = /^[A-Za-z0-9._-]{0,20}$/;
const KEYS = {
  main: 'gitflow.branch.master',
  develop: 'gitflow.branch.develop',
  feature: 'gitflow.prefix.feature',
  release: 'gitflow.prefix.release',
  hotfix: 'gitflow.prefix.hotfix',
  versiontag: 'gitflow.prefix.versiontag',
};
const DEFAULT_PREFIX = { feature: 'feature/', release: 'release/', hotfix: 'hotfix/' };
const BLOCKING = ['merge', 'rebase', 'cherry-pick', 'revert'];

// The same settings git-flow (AVH) keeps in the repository's git config, so either tool can carry on from the other
export function gitflowRoutes({ repo, run, out, exclusive, currentBranch, checkRefName }) {
  async function read(key) {
    const res = await run(['config', '--local', '--get', KEYS[key]], { ok: [0, 1] });
    return res.code === 0 ? res.stdout.trim() : null;
  }

  async function settings() {
    const [main, develop, feature, release, hotfix, versiontag] = await Promise.all(Object.keys(KEYS).map(read));
    return { initialized: Boolean(main && develop), main, develop, prefixes: { feature: feature ?? DEFAULT_PREFIX.feature, release: release ?? DEFAULT_PREFIX.release, hotfix: hotfix ?? DEFAULT_PREFIX.hotfix, versiontag: versiontag ?? '' } };
  }

  const exists = async (branch) => (await run(['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], { ok: [0, 1] })).code === 0;
  const isAncestor = async (ancestor, descendant) => (await run(['merge-base', '--is-ancestor', ancestor, descendant], { ok: [0, 1] })).code === 0;

  async function requireReady({ needClean = true } = {}) {
    const active = (await detectOperations(repo)).find((op) => BLOCKING.includes(op.kind));
    if (active) throw new HttpError(409, `Finish or abort the ${active.kind} first`);
    if (needClean && (await out(['status', '--porcelain', '--untracked-files=no'])).trim() !== '') {
      throw new HttpError(409, 'Commit or stash your changes first');
    }
  }

  async function requireFlow() {
    const flow = await settings();
    if (!flow.initialized) throw new HttpError(409, 'Git flow is not set up in this repository yet');
    return flow;
  }

  function branchOf(flow, body) {
    if (!TYPES.includes(body.type)) throw new HttpError(400, 'type must be feature, release or hotfix');
    if (typeof body.name !== 'string' || !NAME.test(body.name) || body.name.includes('..')) {
      throw new HttpError(400, 'Use letters, digits and . _ - / in the name');
    }
    return `${flow.prefixes[body.type]}${body.name}`;
  }

  async function switchTo(branch) {
    if ((await currentBranch()) !== branch) await run(['switch', branch]);
  }

  // Merges source into target with a merge commit, unless target already has it. A conflict is left for the
  // conflict banner, and finishing again carries on from there.
  async function merge(target, source) {
    await switchTo(target);
    if (await isAncestor(source, target)) return;
    try {
      await run(['merge', '--no-ff', '--no-edit', source]);
    } catch (error) {
      if ((await run(['rev-parse', '-q', '--verify', 'MERGE_HEAD'], { ok: [0, 1] })).code === 0) {
        throw new HttpError(409, `Conflicts while merging ${source} into ${target}. Resolve them and finish the merge, then finish this again.`, { code: 'conflict' });
      }
      throw error;
    }
  }

  return {
    'GET /api/gitflow': async () => {
      const flow = await settings();
      const branches = (await out(['for-each-ref', '--format=%(refname:short)', 'refs/heads'])).split('\n').filter(Boolean);
      const current = await currentBranch();
      const open = Object.fromEntries(TYPES.map((type) => [type, branches.filter((b) => b.startsWith(flow.prefixes[type])).map((b) => b.slice(flow.prefixes[type].length))]));
      const type = flow.initialized && current ? TYPES.find((t) => current.startsWith(flow.prefixes[t])) : undefined;
      return { ...flow, branches, open, current: type ? { type, name: current.slice(flow.prefixes[type].length) } : null };
    },

    'POST /api/gitflow/init': ({ body }) =>
      exclusive(async () => {
        const main = await checkRefName('heads', body.main);
        const develop = await checkRefName('heads', body.develop);
        if (main === develop) throw new HttpError(400, 'The production and development branches must be different');
        if (!(await exists(main))) throw new HttpError(404, `The branch ${main} does not exist`);
        const prefixes = Object.fromEntries(TYPES.map((t) => [t, body[t] ?? DEFAULT_PREFIX[t]]));
        for (const prefix of Object.values(prefixes)) if (typeof prefix !== 'string' || !PREFIX.test(prefix) || prefix.startsWith('.') || prefix.includes('..')) throw new HttpError(400, 'A prefix is a word ending with /, such as feature/');
        if (new Set(Object.values(prefixes)).size !== TYPES.length) throw new HttpError(400, 'The prefixes must be different');
        const versiontag = body.versiontag ?? '';
        if (typeof versiontag !== 'string' || !VERSION_TAG.test(versiontag)) throw new HttpError(400, 'The version tag prefix may use letters, digits and . _ - only');
        if (!(await exists(develop))) await run(['branch', develop, main]);
        const values = { main, develop, ...prefixes, versiontag };
        for (const [key, value] of Object.entries(values)) await run(['config', '--local', KEYS[key], value]);
        return { ok: true };
      }),

    'POST /api/gitflow/start': ({ body }) =>
      exclusive(async () => {
        const flow = await requireFlow();
        const branch = branchOf(flow, body);
        await checkRefName('heads', branch);
        await requireReady();
        if (await exists(branch)) throw new HttpError(409, `${branch} already exists`);
        const base = body.type === 'hotfix' ? flow.main : flow.develop;
        if (!(await exists(base))) throw new HttpError(409, `The branch ${base} does not exist`);
        await run(['switch', '-c', branch, base]);
        return { ok: true, branch };
      }),

    // Feature: merge into develop. Release and hotfix: merge into the production branch, tag it, merge it back into develop.
    // Each step is skipped when it is already done, so after a conflict the same call carries on.
    'POST /api/gitflow/finish': ({ body }) =>
      exclusive(async () => {
        const flow = await requireFlow();
        const branch = branchOf(flow, body);
        if (!(await exists(branch))) throw new HttpError(404, `${branch} does not exist`);
        await requireReady();
        const message = typeof body.message === 'string' && body.message.trim() !== '' ? body.message.trim().slice(0, 200) : `${body.type[0].toUpperCase()}${body.type.slice(1)} ${body.name}`;
        let tag = null;
        if (body.type === 'feature') {
          await merge(flow.develop, branch);
        } else {
          await merge(flow.main, branch);
          tag = `${flow.prefixes.versiontag}${body.name}`;
          if ((await run(['rev-parse', '--verify', '--quiet', `refs/tags/${tag}`], { ok: [0, 1] })).code !== 0) {
            await run(['tag', '-a', '-F', '-', tag, flow.main], { input: `${message}\n` });
          }
          await merge(flow.develop, flow.main);
        }
        const deleted = body.keep !== true;
        if (deleted) await run(['branch', '-d', branch]);
        return { ok: true, branch: await currentBranch(), deleted, tag };
      }),
  };
}
