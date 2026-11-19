import { createHash, timingSafeEqual } from 'node:crypto';

export const TOKEN_HEADER = 'x-lazygit-token';

const digest = (value) => createHash('sha256').update(value).digest();

export function tokenMatches(given, expected) {
  if (typeof given !== 'string' || given === '') return false;
  return timingSafeEqual(digest(given), digest(expected));
}

function originAllowed(origin, hosts) {
  try {
    return hosts.has(new URL(origin).host.toLowerCase());
  } catch {
    return false;
  }
}

export function checkRequest({ method, headers, pathname }, { token, hosts }) {
  if (pathname === '/healthz') return null;

  if (!hosts.has((headers.host ?? '').toLowerCase())) {
    return { status: 421, message: 'Host not allowed' };
  }
  if (!pathname.startsWith('/api/')) return null;

  if (!tokenMatches(headers[TOKEN_HEADER], token)) {
    return { status: 401, message: 'Missing or invalid token' };
  }
  if (headers.origin && !originAllowed(headers.origin, hosts)) {
    return { status: 403, message: 'Origin not allowed' };
  }
  if (method !== 'GET' && method !== 'HEAD' && !/^application\/json(\s*;|$)/i.test(headers['content-type'] ?? '')) {
    return { status: 415, message: 'Content-Type must be application/json' };
  }
  return null;
}
