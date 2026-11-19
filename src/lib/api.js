const TOKEN_KEY = 'lazygit-ui-token';
const TOKEN_HEADER = 'x-lazygit-token';

let token = null;

export class ApiError extends Error {
  constructor(message, status, requestId) {
    super(message);
    this.status = status;
    this.requestId = requestId;
  }
}

export function initToken() {
  const url = new URL(window.location.href);
  const fromUrl = url.searchParams.get('t');
  try {
    if (fromUrl) {
      sessionStorage.setItem(TOKEN_KEY, fromUrl);
      url.searchParams.delete('t');
      window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
    }
    token = fromUrl ?? sessionStorage.getItem(TOKEN_KEY);
  } catch {
    token = fromUrl;
  }
  return Boolean(token);
}

async function request(method, path, body) {
  const response = await fetch(path, {
    method,
    headers: {
      [TOKEN_HEADER]: token ?? '',
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let payload = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }
  if (!response.ok) {
    throw new ApiError(payload?.error ?? `Request failed (${response.status})`, response.status, payload?.requestId);
  }
  return payload;
}

const get = (path, params) => request('GET', params ? `${path}?${new URLSearchParams(params)}` : path);
const post = (path, body = {}) => request('POST', path, body);

export const api = {
  meta: () => get('/api/meta'),
  status: () => get('/api/status'),
  branches: () => get('/api/branches'),
  log: () => get('/api/log'),
  stashes: () => get('/api/stashes'),
  diff: (path, area) => get('/api/diff', { path, area }),
  commitDiff: (hash) => get('/api/commit', { hash }),
  stashDiff: (ref) => get('/api/stash', { ref }),
  stage: (paths) => post('/api/stage', { paths }),
  unstage: (paths) => post('/api/unstage', { paths }),
  discard: (paths, untracked) => post('/api/discard', { paths, untracked, confirm: true }),
  commit: (message) => post('/api/commit', { message }),
  checkout: (branch) => post('/api/checkout', { branch }),
  createBranch: (name) => post('/api/branch', { name }),
  stashPush: (message) => post('/api/stash/push', { message }),
  stashPop: (ref) => post('/api/stash/pop', { ref }),
  stashDrop: (ref) => post('/api/stash/drop', { ref, confirm: true }),
};

export function errorText(error) {
  const ref = error?.requestId ? ` (ref ${error.requestId.slice(0, 8)})` : '';
  return `${error?.message ?? 'Something went wrong'}${ref}`;
}
