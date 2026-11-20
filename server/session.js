import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { TOKEN_HEADER } from './security.js';

// One file per port, so a second instance (or a test) on another port never replaces the link
export function sessionPath(projectDir, port) {
  return join(projectDir, '.legit', `session-${port}.json`);
}

export function writeSession(path, session) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(path, `${JSON.stringify(session)}\n`, { mode: 0o600 });
}

export function readSession(path) {
  let data;
  try {
    data = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
  const valid = data && typeof data.url === 'string' && typeof data.token === 'string' && Number.isInteger(data.port);
  return valid ? data : null;
}

// Only the instance that wrote the file removes it
export function removeSession(path, token) {
  if (readSession(path)?.token === token) rmSync(path, { force: true });
}

// The port may belong to another program that answers 200 to anything: require Legit's
// meta response with the saved token, and a 401 without it
export async function findRunning(path, port, { timeoutMs = 2000 } = {}) {
  const session = readSession(path);
  if (!session || session.port !== port) return null;
  const meta = (headers) =>
    fetch(`http://127.0.0.1:${port}/api/meta`, { headers, signal: AbortSignal.timeout(timeoutMs) });
  try {
    const withToken = await meta({ [TOKEN_HEADER]: session.token });
    const body = withToken.ok ? await withToken.json() : null;
    if (typeof body?.version !== 'string' || typeof body?.root !== 'string') return null;
    const without = await meta({});
    return without.status === 401 ? session : null;
  } catch {
    return null;
  }
}
