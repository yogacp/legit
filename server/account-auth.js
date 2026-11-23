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
