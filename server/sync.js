import { authHint, withoutCredentialHelpers } from './account-auth.js';
import { gitPolicy } from './askpass.js';
import { networkEnv } from './jobs.js';
import { HttpError, safeBranchName } from './validate.js';

const PULL_MODES = {
  'ff-only': ['--ff-only'],
  merge: ['--no-rebase', '--no-edit'],
  rebase: ['--rebase'],
};
const PROTECTED = new Set(['main', 'master']);

export function syncRoutes({ repo, run, out, currentBranch, runner, protocols, hosted = null, askpass = null, log = () => {} }) {
  async function remotes() {
    return (await out(['remote'])).split('\n').filter(Boolean);
  }

  async function config(key) {
    const res = await run(['config', '--get', key], { ok: [0, 1] });
    return res.code === 0 ? res.stdout.trim() : null;
  }

  async function requireBranch() {
    const branch = await currentBranch();
    if (!branch) throw new HttpError(409, 'Check out a branch first (HEAD is detached)');
    return branch;
  }

  // The current branch, or the local branch the request names (pushing another branch from the branch menu)
  async function pushBranch(named) {
    if (named === undefined) return requireBranch();
    const name = safeBranchName(named);
    const exists = await run(['rev-parse', '--verify', '--quiet', `refs/heads/${name}`], { ok: [0, 1] });
    if (exists.code !== 0) throw new HttpError(404, 'Branch not found');
    return name;
  }

  // chosen: a remote picked in the UI; only names git itself lists are accepted
  async function pushTarget(branch, chosen) {
    const known = await remotes();
    if (chosen !== undefined && (typeof chosen !== 'string' || !known.includes(chosen))) {
      throw new HttpError(400, 'Choose one of the configured remotes');
    }
    const upstreamRemote = await config(`branch.${branch}.remote`);
    const upstreamMerge = await config(`branch.${branch}.merge`);
    const remote = chosen ?? upstreamRemote ?? (known.includes('origin') ? 'origin' : known[0]);
    if (!remote) throw new HttpError(409, 'This repository has no remote to push to');
    if (!known.includes(remote)) throw new HttpError(409, `The upstream remote "${remote}" is not a configured remote`);
    const toUpstream = remote === upstreamRemote && upstreamMerge?.startsWith('refs/heads/');
    const target = toUpstream ? upstreamMerge : `refs/heads/${branch}`;
    return { remote, target, hasUpstream: Boolean(upstreamRemote && upstreamMerge) };
  }

  async function argsFor(body) {
    if (body.action === 'fetch') return { args: ['fetch', '--all', '--prune', '--progress'], meta: {}, remoteNames: await remotes() };

    if (body.action === 'pull') {
      const branch = await requireBranch();
      const mode = body.mode ?? 'ff-only';
      if (!Object.hasOwn(PULL_MODES, mode)) throw new HttpError(400, 'mode must be ff-only, merge or rebase');
      const upstream = await run(['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{upstream}'], { ok: [0, 128] });
      if (upstream.code !== 0) throw new HttpError(409, `${branch} has no upstream branch yet. Push it first.`);
      const upstreamRemote = await config(`branch.${branch}.remote`);
      return { args: ['pull', '--progress', ...PULL_MODES[mode]], meta: { branch, mode }, remoteNames: upstreamRemote ? [upstreamRemote] : [] };
    }

    if (body.action === 'push') {
      const branch = await pushBranch(body.branch);
      const { remote, target, hasUpstream } = await pushTarget(branch, body.remote);
      const force = body.force === true;
      if (force) {
        const targetName = target.slice('refs/heads/'.length);
        if (PROTECTED.has(branch) || PROTECTED.has(targetName)) throw new HttpError(403, 'Force push to main or master is not allowed here');
        if (body.confirmName !== branch) throw new HttpError(400, `Type the branch name (${branch}) to confirm a force push`);
      }
      return {
        args: [
          'push',
          '--progress',
          ...(hasUpstream ? [] : ['--set-upstream']),
          ...(force ? [`--force-with-lease=${target}`] : []),
          ...(body.tags === true ? ['--tags'] : []),
          remote,
          `refs/heads/${branch}:${target}`,
        ],
        meta: { branch, remote, force },
        remoteNames: [remote],
      };
    }

    throw new HttpError(400, 'action must be fetch, pull or push');
  }

  // The https hosts of the remotes a job talks to, with the connected account each one belongs to (if any).
  // A push goes to the push address. URLs are only read for their host; a login inside one is never kept.
  async function httpsTargets(remoteNames, push) {
    const targets = [];
    for (const name of remoteNames) {
      let authority = null;
      try {
        const url = (await out(['remote', 'get-url', ...(push ? ['--push'] : []), name])).trim();
        const parsed = new URL(url);
        if (parsed.protocol === 'https:') authority = parsed.host.toLowerCase();
      } catch {
        authority = null;
      }
      if (authority && !targets.some((t) => t.authority === authority)) {
        targets.push({ authority, accountId: hosted?.accountForCloneHost(authority)?.id ?? null });
      }
    }
    return targets;
  }

  return {
    'POST /api/sync': async ({ body }) => {
      if (!runner) throw new HttpError(500, 'Background jobs are not available');
      if (body.useAccount !== undefined && typeof body.useAccount !== 'boolean') throw new HttpError(400, 'useAccount must be true or false');
      if (runner.status().status === 'running') throw new HttpError(409, 'Another git job is already running');
      const { args, meta, remoteNames = [] } = await argsFor(body);
      const kind = body.action;

      const targets = await httpsTargets(remoteNames, kind === 'push');
      const matching = targets.filter((t) => t.accountId);
      const canUseAccount = Boolean(askpass?.available && hosted?.available());
      let env = networkEnv(protocols);
      let grant = null;
      if (body.useAccount === true) {
        if (!canUseAccount) throw new HttpError(409, 'Connected accounts are not available here');
        if (matching.length === 0) throw new HttpError(409, "No connected account matches the remote's host");
        grant = await askpass.issue({ purpose: kind, answer: gitPolicy({ hosted, targets: matching }) });
        env = { ...withoutCredentialHelpers(env), ...grant.env, GIT_ASKPASS: grant.program };
      }
      const viaAccount = grant !== null;
      const host = (matching[0] ?? targets[0])?.authority;
      const explain = host
        ? (error) => authHint(error, { host, usedAccount: viaAccount, canConnect: Boolean(hosted?.available()), write: kind === 'push', accountAvailable: canUseAccount && matching.length > 0 })
        : undefined;

      try {
        const started = runner.start({
          kind,
          args,
          cwd: repo,
          env,
          meta: { ...meta, ...(canUseAccount && matching.length > 0 ? { accountHost: matching[0].authority } : {}), ...(viaAccount ? { viaAccount: true } : {}) },
          scope: repo,
          onFinish: () => grant?.revoke(),
          explain,
        });
        if (viaAccount) {
          grant.attach(started.id);
          log({ level: 'info', event: 'sync_account_used', job_id: started.id, kind, hosts: matching.map((t) => t.authority) });
        }
        return { ...started, here: true };
      } catch (error) {
        grant?.revoke();
        throw error;
      }
    },

    'GET /api/sync/job': async () => {
      if (!runner) throw new HttpError(500, 'Background jobs are not available');
      return runner.statusFor(repo);
    },

    'POST /api/sync/cancel': async () => {
      if (!runner) throw new HttpError(500, 'Background jobs are not available');
      return runner.cancelFor(repo);
    },
  };
}
