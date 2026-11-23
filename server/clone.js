import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { gitPolicy } from './askpass.js';
import { networkEnv } from './jobs.js';
import { HttpError } from './validate.js';

export const DEFAULT_PROTOCOLS = ['https', 'ssh'];
const SCP_LIKE = /^([A-Za-z0-9._-]+)@([A-Za-z0-9.-]+):([^\s]+)$/;
const HOST = /^[A-Za-z0-9.-]+$/;

export function parseCloneUrl(value, protocols = DEFAULT_PROTOCOLS) {
  if (typeof value !== 'string') throw new HttpError(400, 'Repository URL is required');
  const url = value.trim();
  if (url === '' || url.length > 2048 || /[\s\0]/.test(url) || url.startsWith('-') || url.includes('::')) {
    throw new HttpError(400, 'Repository URL is not valid');
  }

  const scp = SCP_LIKE.exec(url);
  if (scp) {
    const [, , host, path] = scp;
    if (host.startsWith('-') || path.startsWith('-')) throw new HttpError(400, 'Repository URL is not valid');
    if (!protocols.includes('ssh')) throw new HttpError(400, 'SSH clones are disabled');
    return { url, protocol: 'ssh', host, name: repoName(path) };
  }

  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new HttpError(400, 'Use an https:// URL or git@host:owner/repo.git');
  }
  const protocol = parsed.protocol.replace(/:$/, '');
  if (!protocols.includes(protocol)) {
    throw new HttpError(400, `Protocol ${protocol} is not allowed. Allowed: ${protocols.join(', ')}`);
  }
  if (protocol === 'https' || protocol === 'http') {
    if (parsed.username || parsed.password) {
      throw new HttpError(400, 'Remove the username or token from the URL. Git uses your credential manager instead.');
    }
  }
  if (protocol !== 'file' && (!HOST.test(parsed.hostname) || parsed.hostname.startsWith('-'))) {
    throw new HttpError(400, 'Repository host is not valid');
  }
  if (parsed.pathname.split('/').some((s) => s.startsWith('-'))) throw new HttpError(400, 'Repository URL is not valid');
  return { url, protocol, host: parsed.hostname || 'local', name: repoName(parsed.pathname) };
}

function repoName(path) {
  const last = path.replace(/\/+$/, '').split(/[/:]/).pop() ?? '';
  const name = last.replace(/\.git$/, '');
  return /^[A-Za-z0-9._-]+$/.test(name) && !name.startsWith('.') && !name.startsWith('-') ? name : 'repo';
}

function isEmptyDir(path) {
  try {
    return readdirSync(path).length === 0;
  } catch {
    return false;
  }
}

const AUTH_FAILURE = /could not read (Username|Password)|terminal prompts disabled|Authentication failed|HTTP Basic: Access denied|returned error: 40[13]/i;

// What to tell the person when a clone over https is refused for lack of (valid) credentials
export function cloneHint(error, { protocol = 'https', host, usedAccount, canConnect }) {
  if (protocol === 'ssh') {
    if (/Host key verification failed/i.test(error)) return `${error} Trust ${host} first: Settings › SSH keys › Trust a host.`;
    if (/Permission denied \(publickey/i.test(error)) {
      return `${error} Check that your public key is added on ${host}, and that a key with a passphrase is loaded in ssh-agent (Settings › SSH keys).`;
    }
    return error;
  }
  if (!AUTH_FAILURE.test(error)) return error;
  if (usedAccount) {
    return `${error} Legit used your ${host} account. Check that its token can read repositories (GitLab: read_repository; GitHub: read access to Contents, or the repo scope).`;
  }
  return `${error} ${canConnect ? `Connect your ${host} account in Remote, or save` : 'Save'} a login for ${host} in git.`;
}

// git offers every stored credential to the helpers again after a login worked; the token must not end up in one
function withoutCredentialHelpers(env) {
  const count = Number.parseInt(env.GIT_CONFIG_COUNT ?? '0', 10);
  const n = Number.isInteger(count) && count >= 0 ? count : 0;
  return { ...env, GIT_CONFIG_COUNT: String(n + 1), [`GIT_CONFIG_KEY_${n}`]: 'credential.helper', [`GIT_CONFIG_VALUE_${n}`]: '' };
}

export function createCloner({ getWorkspace, protocols = DEFAULT_PROTOCOLS, runner, hosted = null, askpass = null }) {
  async function start(body) {
    const source = parseCloneUrl(body.url, protocols);
    const { rel, target } = getWorkspace().targetPath(
      typeof body.folder === 'string' && body.folder.trim() !== '' ? body.folder.trim() : source.name,
    );
    if (existsSync(target) && !isEmptyDir(target)) throw new HttpError(409, `Folder ${rel} already exists and is not empty`);
    if (runner.status().status === 'running') throw new HttpError(409, 'Another git job is already running');
    mkdirSync(dirname(target), { recursive: true });

    const authority = source.protocol === 'https' ? new URL(source.url).host.toLowerCase() : null;
    const account = authority && askpass?.available ? hosted?.accountForCloneHost(authority) : null;
    let env = networkEnv(protocols);
    let grant = null;
    if (account) {
      grant = await askpass.issue({ purpose: 'clone', answer: gitPolicy({ hosted, authority, accountId: account.id }) });
      env = { ...withoutCredentialHelpers(env), ...grant.env, GIT_ASKPASS: grant.program };
    }
    const explain = (error) => cloneHint(error, { protocol: source.protocol, host: source.host, usedAccount: Boolean(account), canConnect: Boolean(hosted?.available()) });

    try {
      const started = runner.start({
        kind: 'clone',
        args: ['clone', '--progress', '--', source.url, target],
        env,
        meta: { folder: rel, host: source.host, protocol: source.protocol },
        onFinish: () => grant?.revoke(),
        explain,
      });
      grant?.attach(started.id);
      return started;
    } catch (error) {
      grant?.revoke();
      throw error;
    }
  }

  return { start };
}
