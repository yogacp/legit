import { gitPolicy } from './askpass.js';
import { HttpError } from './validate.js';

// What a job that signs in with a connected hosted account needs besides the broker: git's own credential helpers must
// stay out of it, and a failure should say what to check. Shared by clone and by fetch, pull and push.

export const AUTH_FAILURE = /could not read (Username|Password)|terminal prompts disabled|Authentication failed|HTTP Basic: Access denied|returned error: 40[13]/i;

// git offers every credential that worked to the helpers again afterwards; the token must not end up in one
export function withoutCredentialHelpers(env) {
  const count = Number.parseInt(env.GIT_CONFIG_COUNT ?? '0', 10);
  const n = Number.isInteger(count) && count >= 0 ? count : 0;
  return { ...env, GIT_CONFIG_COUNT: String(n + 1), [`GIT_CONFIG_KEY_${n}`]: 'credential.helper', [`GIT_CONFIG_VALUE_${n}`]: '' };
}

// What to tell the person when an https job is refused for lack of (valid) credentials. write: the job changes the remote.
export function authHint(error, { host, usedAccount, canConnect, write = false, accountAvailable = false }) {
  if (!AUTH_FAILURE.test(error)) return error;
  if (usedAccount) {
    const scope = write ? 'write to repositories (GitLab: write_repository; GitHub: repo, or write access to Contents)' : 'read repositories (GitLab: read_repository; GitHub: read access to Contents, or the repo scope)';
    return `${error} Legit used your ${host} account. Check that its token can ${scope}.`;
  }
  if (accountAvailable) return `${error} Your ${host} account is connected: use Retry with your account.`;
  return `${error} ${canConnect ? `Connect your ${host} account in Remote, or save` : 'Save'} a login for ${host} in git.`;
}

// The authority (host and port) of an https address, nothing else; null for anything that is not https. A login inside the
// address is ignored and never kept.
export function httpsAuthority(url) {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' ? parsed.host.toLowerCase() : null;
  } catch {
    return null;
  }
}

const FALLBACK_LIMIT = 64;

// Everything a network job needs to sign in with a connected account, or to say how to. targets are the https hosts the job
// talks to: [{ authority, count }], count being how many git processes will ask for a login there (a fetch of three
// remotes on one host is three). useAccount is the caller's request body value. anyAccountHost lets hosts found while the
// job runs (nested submodules) sign in too, if a connected account belongs to them.
// Returns { start(runner, options) } where start runs the job with the account grant, its hints and its meta.
export function accountJob({ hosted, askpass, baseEnv, targets, useAccount, kind, write = false, anyAccountHost = false, log = () => {} }) {
  if (useAccount !== undefined && typeof useAccount !== 'boolean') throw new HttpError(400, 'useAccount must be true or false');
  const counts = new Map();
  for (const t of targets) if (t.authority) counts.set(t.authority, (counts.get(t.authority) ?? 0) + (t.count ?? 1));
  const known = [...counts].map(([authority, count]) => ({ authority, count, accountId: hosted?.accountForCloneHost(authority)?.id ?? null }));
  const matching = known.filter((t) => t.accountId);
  const canUseAccount = Boolean(askpass?.available && hosted?.available());
  return {
    async start(runner, { kind: jobKind, args, cwd, meta = {}, scope, onFinish }) {
      let env = baseEnv;
      let grant = null;
      if (useAccount === true) {
        if (!canUseAccount) throw new HttpError(409, 'Connected accounts are not available here');
        if (matching.length === 0) throw new HttpError(409, "No connected account matches the remote's host");
        grant = await askpass.issue({
          purpose: jobKind ?? kind,
          answer: gitPolicy({
            hosted,
            targets: matching.map((t) => ({ authority: t.authority, accountId: t.accountId, limit: 2 * t.count })),
            fallback: anyAccountHost ? (host) => hosted.accountForCloneHost(host)?.id ?? null : null,
            fallbackLimit: 2 * FALLBACK_LIMIT,
          }),
        });
        env = { ...withoutCredentialHelpers(baseEnv), ...grant.env, GIT_ASKPASS: grant.program };
      }
      const viaAccount = grant !== null;
      const host = (matching[0] ?? known[0])?.authority;
      const explain = host ? (error) => authHint(error, { host, usedAccount: viaAccount, canConnect: Boolean(hosted?.available()), write, accountAvailable: canUseAccount && matching.length > 0 }) : undefined;
      try {
        const started = runner.start({
          kind: jobKind ?? kind,
          args,
          cwd,
          env,
          meta: { ...meta, ...(canUseAccount && matching.length > 0 ? { accountHost: matching[0].authority } : {}), ...(viaAccount ? { viaAccount: true } : {}) },
          scope,
          onFinish: (status) => {
            grant?.revoke();
            onFinish?.(status);
          },
          explain,
        });
        if (viaAccount) {
          grant.attach(started.id);
          log({ level: 'info', event: 'sync_account_used', job_id: started.id, kind: jobKind ?? kind, hosts: matching.map((t) => t.authority) });
        }
        return started;
      } catch (error) {
        grant?.revoke();
        throw error;
      }
    },
  };
}
