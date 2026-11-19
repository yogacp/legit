import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import { dirname } from 'node:path';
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

export function createCloner({ getWorkspace, protocols = DEFAULT_PROTOCOLS, runner }) {
  function start(body) {
    const source = parseCloneUrl(body.url, protocols);
    const { rel, target } = getWorkspace().targetPath(
      typeof body.folder === 'string' && body.folder.trim() !== '' ? body.folder.trim() : source.name,
    );
    if (existsSync(target) && !isEmptyDir(target)) throw new HttpError(409, `Folder ${rel} already exists and is not empty`);
    if (runner.status().status === 'running') throw new HttpError(409, 'Another git job is already running');
    mkdirSync(dirname(target), { recursive: true });

    return runner.start({
      kind: 'clone',
      args: ['clone', '--progress', '--', source.url, target],
      env: networkEnv(protocols),
      meta: { folder: rel, host: source.host, protocol: source.protocol },
    });
  }

  return { start };
}
