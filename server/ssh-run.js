import { spawn } from 'node:child_process';
import { HttpError } from './validate.js';

// Runs one OpenSSH tool (ssh-keygen, ssh-keyscan, ssh-add) without a shell; the output is capped and never leaves the caller
export function runSsh(command, args, { env = {}, timeout = 15_000, input = null } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { env: { PATH: process.env.PATH, LC_ALL: 'C', ...env }, stdio: [input === null ? 'ignore' : 'pipe', 'pipe', 'pipe'], windowsHide: true });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (chunk) => (stdout += chunk.slice(0, 16_384)));
    child.stderr.setEncoding('utf8').on('data', (chunk) => (stderr += chunk.slice(0, 4096)));
    if (input !== null) {
      child.stdin.on('error', () => {});
      child.stdin.end(input);
    }
    const timer = setTimeout(() => child.kill('SIGKILL'), timeout);
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error.code === 'ENOENT' ? new HttpError(501, `${command} was not found. Install an OpenSSH client.`) : error);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

export const FINGERPRINT_LINE = /^(\d+) (SHA256:\S+) .* \(([A-Za-z0-9-]+)\)$/;
