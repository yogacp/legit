import { execFile } from 'node:child_process';
import { HttpError } from './validate.js';

export function gitEnv(extra = {}) {
  return {
    ...process.env,
    GIT_TERMINAL_PROMPT: '0',
    GIT_LITERAL_PATHSPECS: '1',
    GIT_OPTIONAL_LOCKS: '0',
    GIT_EDITOR: ':',
    LC_ALL: 'C',
    ...extra,
  };
}

// Remote URLs in repo config can carry user:token; never let them reach the UI or the logs
export function redact(text) {
  return String(text ?? '').replace(/([a-z][a-z0-9+.-]*:\/\/)[^/@\s]+@/gi, '$1***@');
}

function firstLines(text, count = 3) {
  return redact(text).trim().split('\n').slice(0, count).join('\n').slice(0, 400);
}

export function git(cwd, args, { input, ok = [0], max = 20 * 1024 * 1024, timeout = 30_000, raw = false, env } = {}) {
  return new Promise((resolve, reject) => {
    const child = execFile(
      'git',
      args,
      { cwd, env: gitEnv(env), encoding: 'utf8', maxBuffer: max, timeout, windowsHide: true },
      (err, stdout, stderr) => {
        if (!err) return resolve({ stdout, stderr, code: 0 });
        if (typeof err.code === 'number' && (raw || ok.includes(err.code))) {
          return resolve({ stdout, stderr, code: err.code });
        }
        if (err.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return reject(new HttpError(413, 'Git output too large'));
        if (err.killed) return reject(new HttpError(504, 'Git command timed out'));
        if (err.code === 'ENOENT') return reject(new HttpError(500, 'git executable or working folder not found'));
        // merge and rebase report conflicts on stdout; err.message would only echo the command line
        const detail = stderr.trim() || stdout.trim() || `git ${args[0]} failed (exit code ${err.code})`;
        return reject(new HttpError(409, firstLines(detail)));
      },
    );
    // EPIPE here only means git exited early; the exit status reaches the callback above
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}
