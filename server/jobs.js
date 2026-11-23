import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { gitEnv, redact } from './git.js';
import { HttpError } from './validate.js';

// git clone/fetch/push run git-remote-https or ssh as grandchildren; killing only the parent leaves them holding the pipes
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

export function networkEnv(protocols) {
  return gitEnv({
    GIT_ALLOW_PROTOCOL: protocols.join(':'),
    GIT_SSH_COMMAND: 'ssh -o BatchMode=yes -o ConnectTimeout=15',
  });
}

const ERROR_LINE = /^(fatal|error|ERROR|hint: Updates were rejected)|denied|not found|Could not|rejected|Not possible|diverg/i;

// git lists the affected files on the lines after "...:" (for example local changes blocking a merge)
const WRAPPER = /^(fatal: clone of |Failed to clone |fatal: Failed to recurse into submodule path)/;

export function errorSummary(lines, code) {
  const index = lines.findLastIndex((l) => ERROR_LINE.test(l));
  if (index < 0) return (lines.at(-1) ?? `git exited with code ${code}`).slice(0, 300);
  let text = lines[index];
  // ssh says why on the line before git's generic "Could not read from remote repository"
  if (/^fatal: Could not read from remote repository/.test(text) && index > 0 && !/^(remote:|Cloning into|Fetching|From )/.test(lines[index - 1])) {
    text = `${lines[index - 1]} ${text}`;
  }
  // git submodule reports its own wrapper ("clone of ... failed") after the real reason; keep the reason in front
  if (WRAPPER.test(text)) {
    const reason = lines.slice(0, index).findLast((l) => /^(fatal|error):/.test(l) && !WRAPPER.test(l));
    if (reason) text = `${reason} ${text}`;
  }
  if (text.endsWith(':')) {
    const rest = lines.slice(index + 1, index + 6);
    const stop = rest.findIndex((l) => /^(Aborting|hint:)/.test(l));
    text = `${text} ${(stop < 0 ? rest : rest.slice(0, stop)).join(' ')}`;
  }
  return text.trim().slice(0, 300);
}

// One network job at a time: the UI has a single user and git locks would collide anyway
export function createJobRunner({ timeoutMs = 30 * 60_000, log }) {
  let job = null;
  let child = null;

  function snapshot() {
    if (!job) return { status: 'idle' };
    const { tail, cancelReason, scope, onFinish, explain, ...visible } = job;
    return visible;
  }

  // scope is the repository a job runs in (absolute path); it stays on the server, callers only learn whether it is theirs
  function statusFor(scope) {
    return { ...snapshot(), here: Boolean(job) && job.scope === scope };
  }

  function cancelFor(scope) {
    if (job?.status === 'running' && job.scope !== scope) throw new HttpError(409, 'The running job belongs to another repository');
    return { ...cancel(), here: true };
  }

  function finish(status, error = null) {
    if (job.status !== 'running') return;
    job.status = status;
    job.error = error;
    job.finishedAt = new Date().toISOString();
    child = null;
    log({
      level: status === 'failed' ? 'warn' : 'info',
      event: 'job_finished',
      job_id: job.id,
      kind: job.kind,
      outcome: status,
      duration_ms: Date.parse(job.finishedAt) - Date.parse(job.startedAt),
    });
    job.onFinish?.(status);
  }

  // explain(summary) may add a hint to the error of a failed job
  function start({ kind, args, cwd, env, meta = {}, scope = null, onFinish, explain }) {
    if (job?.status === 'running') throw new HttpError(409, `A ${job.kind} is already running`);
    job = {
      id: randomUUID(),
      kind,
      ...meta,
      scope,
      status: 'running',
      percent: 0,
      stage: 'Starting',
      error: null,
      startedAt: new Date().toISOString(),
      finishedAt: null,
      tail: [],
      onFinish,
      explain,
    };
    const current = job;
    log({ level: 'info', event: 'job_started', job_id: current.id, kind });

    child = spawn('git', args, {
      cwd,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      detached: process.platform !== 'win32',
    });

    let buffer = '';
    const consume = (chunk) => {
      buffer += chunk;
      const parts = buffer.split(/[\r\n]/);
      buffer = parts.pop();
      for (const line of parts.map((l) => redact(l).trim()).filter(Boolean)) {
        current.tail = [...current.tail.slice(-29), line];
        const match = /^(.*?):\s+(\d{1,3})%/.exec(line);
        if (match) {
          current.stage = match[1].replace(/^remote:\s*/, '');
          current.percent = Number(match[2]);
        } else if (!line.startsWith('remote:')) {
          current.stage = line.slice(0, 160);
        }
      }
    };
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', consume);
    child.stderr.on('data', consume);

    const timer = setTimeout(() => {
      if (current.status === 'running') {
        current.cancelReason = 'timeout';
        killTree(child);
      }
    }, timeoutMs);

    const settle = (code) => {
      clearTimeout(timer);
      if (job !== current) return;
      if (current.cancelReason === 'user') {
        finish('cancelled');
      } else if (current.cancelReason === 'timeout') {
        finish('failed', `${current.kind[0].toUpperCase()}${current.kind.slice(1)} timed out`);
      } else if (code === 0) {
        current.percent = 100;
        current.stage = 'Done';
        finish('done');
      } else {
        const summary = errorSummary([...current.tail, redact(buffer).trim()].filter(Boolean), code);
        finish('failed', current.explain ? current.explain(summary) : summary);
      }
    };
    child.on('error', (error) => {
      clearTimeout(timer);
      if (job === current) finish('failed', error.code === 'ENOENT' ? 'git executable not found' : 'Could not start git');
    });
    // a killed job settles on exit; a normal one waits for close so the last output lines are read
    child.on('exit', (code) => current.cancelReason && settle(code));
    child.on('close', settle);
    return snapshot();
  }

  function cancel() {
    if (job?.status !== 'running' || !child) throw new HttpError(409, 'Nothing is running');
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

  return { start, cancel, cancelFor, shutdown, status: snapshot, statusFor };
}
