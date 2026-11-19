import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readdirSync, existsSync } from 'node:fs';
import { dirname } from 'node:path';
import { gitEnv } from './git.js';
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

// git clone runs git-remote-https/ssh as grandchildren; killing only the parent leaves them holding the pipes
function killTree(child) {
  if (!child?.pid) return;
  if (process.platform === 'win32') {
    execFile('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }, () => {});
    return;
  }
  try {
    process.kill(-child.pid, 'SIGTERM');
  } catch {
    child.kill('SIGTERM');
  }
}

function isEmptyDir(path) {
  try {
    return readdirSync(path).length === 0;
  } catch {
    return false;
  }
}

export function createCloner({ workspace, protocols = DEFAULT_PROTOCOLS, timeoutMs = 30 * 60_000, log }) {
  let job = null;
  let child = null;

  function snapshot() {
    if (!job) return { status: 'idle' };
    const { id, status, folder, host, protocol, percent, stage, error, startedAt, finishedAt } = job;
    return { id, status, folder, host, protocol, percent, stage, error, startedAt, finishedAt };
  }

  function finish(status, error = null) {
    if (job.status !== 'running') return;
    job.status = status;
    job.error = error;
    job.finishedAt = new Date().toISOString();
    child = null;
    log({
      level: status === 'failed' ? 'warn' : 'info',
      event: 'clone_finished',
      clone_id: job.id,
      outcome: status,
      host: job.host,
      protocol: job.protocol,
      duration_ms: Date.parse(job.finishedAt) - Date.parse(job.startedAt),
    });
  }

  function start(body) {
    if (job?.status === 'running') throw new HttpError(409, 'A clone is already running');
    const source = parseCloneUrl(body.url, protocols);
    const { rel, target } = workspace.targetPath(
      typeof body.folder === 'string' && body.folder.trim() !== '' ? body.folder.trim() : source.name,
    );
    if (existsSync(target) && !isEmptyDir(target)) throw new HttpError(409, `Folder ${rel} already exists and is not empty`);
    mkdirSync(dirname(target), { recursive: true });

    job = {
      id: randomUUID(),
      status: 'running',
      folder: rel,
      host: source.host,
      protocol: source.protocol,
      percent: 0,
      stage: 'Starting',
      error: null,
      startedAt: new Date().toISOString(),
      finishedAt: null,
      tail: [],
    };
    const current = job;
    log({ level: 'info', event: 'clone_started', clone_id: current.id, host: current.host, protocol: current.protocol });

    child = spawn('git', ['clone', '--progress', '--', source.url, target], {
      env: gitEnv({
        GIT_ALLOW_PROTOCOL: protocols.join(':'),
        GIT_SSH_COMMAND: 'ssh -o BatchMode=yes -o ConnectTimeout=15',
      }),
      stdio: ['ignore', 'ignore', 'pipe'],
      windowsHide: true,
      detached: process.platform !== 'win32',
    });

    let buffer = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk) => {
      buffer += chunk;
      const parts = buffer.split(/[\r\n]/);
      buffer = parts.pop();
      for (const line of parts.map((l) => l.trim()).filter(Boolean)) {
        current.tail = [...current.tail.slice(-19), line];
        const match = /^(.*?):\s+(\d{1,3})%/.exec(line);
        if (match) {
          current.stage = match[1].replace(/^remote:\s*/, '');
          current.percent = Number(match[2]);
        } else if (!line.startsWith('remote:')) {
          current.stage = line.slice(0, 120);
        }
      }
    });

    const timer = setTimeout(() => {
      if (current.status === 'running') {
        current.cancelReason = 'timeout';
        killTree(child);
      }
    }, timeoutMs);

    child.on('error', (error) => {
      clearTimeout(timer);
      if (job === current) finish('failed', error.code === 'ENOENT' ? 'git executable not found' : 'Could not start git');
    });
    const settle = (code) => {
      clearTimeout(timer);
      if (job !== current) return;
      if (current.cancelReason === 'user') {
        finish('cancelled');
      } else if (current.cancelReason === 'timeout') {
        finish('failed', 'Clone timed out');
      } else if (code === 0) {
        current.percent = 100;
        current.stage = 'Done';
        finish('done');
      } else {
        const lines = [...current.tail, buffer.trim()].filter((l) => /^(fatal|error|ERROR)|denied|not found|Could not/i.test(l));
        finish('failed', (lines.at(-1) ?? current.tail.at(-1) ?? `git exited with code ${code}`).slice(0, 300));
      }
    };
    // a killed clone settles on exit; a normal one waits for close so the last stderr lines are read
    child.on('exit', (code) => current.cancelReason && settle(code));
    child.on('close', settle);

    return snapshot();
  }

  function cancel() {
    if (job?.status !== 'running' || !child) throw new HttpError(409, 'No clone is running');
    job.cancelReason = 'user';
    killTree(child);
    return snapshot();
  }

  function shutdown() {
    if (job?.status === 'running') {
      job.cancelReason = 'user';
      killTree(child);
    }
  }

  return { start, cancel, shutdown, status: snapshot };
}
