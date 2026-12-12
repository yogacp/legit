const TOKEN_KEY = 'legit-token';
const TOKEN_HEADER = 'x-legit-token';

let token = null;

export class ApiError extends Error {
  constructor(message, status, requestId, details = null) {
    super(message);
    this.status = status;
    this.requestId = requestId;
    this.details = details;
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

async function request(method, path, params, body) {
  const query = params ? `?${new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined && v !== null))}` : '';
  const response = await fetch(`${path}${query}`, {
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
    throw new ApiError(payload?.error ?? `Request failed (${response.status})`, response.status, payload?.requestId, payload);
  }
  return payload;
}

const get = (path, params) => request('GET', path, params);
const post = (path, body = {}, params) => request('POST', path, params, body);

async function download(path, params) {
  const response = await fetch(`${path}?${new URLSearchParams(params)}`, { headers: { [TOKEN_HEADER]: token ?? '' } });
  if (!response.ok) {
    let payload = null;
    try {
      payload = await response.json();
    } catch {
      payload = null;
    }
    throw new ApiError(payload?.error ?? `Download failed (${response.status})`, response.status, payload?.requestId);
  }
  const name = /filename="([^"]+)"/.exec(response.headers.get('content-disposition') ?? '')?.[1] ?? 'download';
  const url = URL.createObjectURL(await response.blob());
  const link = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return name;
}

export const api = {
  meta: () => get('/api/meta'),
  repos: () => get('/api/repos'),
  doctor: (repo, deep = false) => get('/api/doctor', repo ? { repo, ...(deep ? { deep: '1' } : {}) } : undefined),
  cloneStatus: () => get('/api/clone'),
  clone: (url, folder) => post('/api/clone', { url, folder }),
  cancelClone: () => post('/api/clone/cancel'),
  folders: (path) => get('/api/fs/dirs', path ? { path } : undefined),
  folderSuggestions: () => get('/api/fs/suggestions'),
  createFolder: (parent, name) => post('/api/fs/mkdir', { parent, name }),
  workspaceFolders: (path) => get('/api/workspace/dirs', path ? { path } : undefined),
  createWorkspaceFolder: (parent, name) => post('/api/workspace/mkdir', { parent, name }),
  setWorkspace: (path) => post('/api/workspace', { path }),
  hostedAccounts: () => get('/api/hosted/accounts'),
  hostedVerify: (account) => get('/api/hosted/verify', { account }),
  hostedRepos: (account, q, page) => get('/api/hosted/repos', { account, ...(q ? { q } : {}), ...(page > 1 ? { page: String(page) } : {}) }),
  sshKeys: () => get('/api/ssh/keys'),
  createSshKey: (body) => post('/api/ssh/keys', body),
  scanSshHost: (host, port) => post('/api/ssh/hosts/scan', { host, ...(port ? { port } : {}) }),
  trustSshHost: (scanId) => post('/api/ssh/hosts/trust', { scanId, confirm: true }),
  addSshKeyToAgent: (name, passphrase, keychain) => post('/api/ssh/agent', { name, ...(passphrase ? { passphrase } : {}), ...(keychain ? { keychain: true } : {}) }),
  openSshHost: (host, account) => post('/api/ssh/open-host', { host, ...(account ? { account } : {}) }),
  openProjectPage: () => post('/api/about/open-project'),
  settings: () => get('/api/settings'),
  setSettings: (patch) => post('/api/settings', patch),
  agentLogs: () => get('/api/ai/agent-logs'),
  setAgentLogs: (enabled) => post('/api/ai/agent-logs', { enabled }),
};

export function repoApi(repo) {
  const r = { repo };
  return {
    status: () => get('/api/status', r),
    branches: () => get('/api/branches', r),
    log: () => get('/api/log', r),
    stashes: () => get('/api/stashes', r),
    diff: (path, area) => get('/api/diff', { ...r, path, area }),
    commitDiff: (hash) => get('/api/commit', { ...r, hash }),
    stashDiff: (ref) => get('/api/stash', { ...r, ref }),
    stage: (paths) => post('/api/stage', { paths }, r),
    unstage: (paths) => post('/api/unstage', { paths }, r),
    discard: (paths, untracked) => post('/api/discard', { paths, untracked, confirm: true }, r),
    commit: (message, paths) => post('/api/commit', { message, paths }, r),
    checkout: (branch, prepare, message) => post('/api/checkout', { branch, prepare, message }, r),
    createBranch: (name) => post('/api/branch', { name }, r),
    stashPush: (message) => post('/api/stash/push', { message }, r),
    stashPop: (ref) => post('/api/stash/pop', { ref }, r),
    stashDrop: (ref) => post('/api/stash/drop', { ref, confirm: true }, r),

    history: ({ scope, remotes, skip, limit }) => get('/api/history', { ...r, scope, remotes: remotes ? '1' : '0', skip, limit }),
    commitDetails: (hash) => get('/api/commit/details', { ...r, hash }),
    commitFile: (hash, path, orig) => get('/api/commit/file', { ...r, hash, path, ...(orig && orig !== path ? { orig } : {}) }),
    tags: () => get('/api/tags', r),
    remotes: () => get('/api/remotes', r),
    downloadPatch: (hash) => download('/api/commit/patch', { ...r, hash }),
    downloadPatchSeries: (hashes) => download('/api/commit/patch', [['repo', repo], ...hashes.map((hash) => ['hash', hash])]),
    downloadArchive: (hash) => download('/api/commit/archive', { ...r, hash }),

    commitAction: (action, body) => post(`/api/commit/${action}`, body, r),
    operation: (action) => post('/api/operation', { action, confirm: action === 'abort' || action === 'skip' }, r),
    resolve: (path, side) => post('/api/resolve', { path, side }, r),
    hunk: (body) => post('/api/hunk', body, r),
    reverse: (body) => post('/api/commit/reverse', body, r),
    checkoutRemote: (name, prepare, message) => post('/api/remote-branch/checkout', { name, prepare, message }, r),
    sync: (body) => post('/api/sync', body, r),
    syncJob: () => get('/api/sync/job', r),
    cancelSync: () => post('/api/sync/cancel', {}, r),
    rebasePlan: (base) => get('/api/rebase/plan', { ...r, base }),
    rebase: (base, steps) => post('/api/rebase', { base, steps, confirm: true }, r),
    repoSettings: () => get('/api/repo-settings', r),
    setCommitTemplate: (mode, custom) => post('/api/repo-settings/commit-template', { mode, ...(custom === undefined ? {} : { custom }) }, r),
    remoteConfig: () => get('/api/remote-config', r),
    addRemote: (name, url) => post('/api/remote-config/add', { name, url }, r),
    setRemoteUrl: (name, url) => post('/api/remote-config/url', { name, url }, r),
    removeRemote: (name) => post('/api/remote-config/remove', { name, confirm: true }, r),
    openInfo: () => get('/api/open/info', r),
    openTarget: (target, extra = {}) => post('/api/open', { target, ...extra }, r),
    submodules: () => get('/api/submodules', r),
    addSubmodule: (body) => post('/api/submodule/add', body, r),
    updateSubmodules: (path, extra = {}) => post('/api/submodule/update', { ...(path ? { path } : {}), ...extra }, r),
    removeSubmodule: (path) => post('/api/submodule/remove', { path, confirm: true }, r),
    subtrees: () => get('/api/subtrees', r),
    subtreeAction: (action, body) => post(`/api/subtree/${action}`, body, r),
    lfs: () => get('/api/lfs', r),
    lfsInstall: () => post('/api/lfs/install', {}, r),
    lfsTrack: (pattern) => post('/api/lfs/track', { pattern }, r),
    lfsUntrack: (pattern) => post('/api/lfs/untrack', { pattern, confirm: true }, r),
    gitflow: () => get('/api/gitflow', r),
    gitflowInit: (body) => post('/api/gitflow/init', body, r),
    gitflowStart: (type, name) => post('/api/gitflow/start', { type, name }, r),
    gitflowFinish: (body) => post('/api/gitflow/finish', body, r),
    checkPatch: (patch) => post('/api/patch/check', { patch }, r),
    applyPatch: (patch, mode) => post('/api/patch/apply', { patch, mode, confirm: true }, r),
    blame: (path, hash) => get('/api/blame', { ...r, path, ...(hash ? { hash } : {}) }),
    untrack: (paths) => post('/api/untrack', { paths, confirm: true }, r),
    ignore: (path) => post('/api/ignore', { path }, r),
    renameBranch: (name, newName) => post('/api/branch/rename', { name, newName }, r),
    deleteBranch: (name, { force = false, confirmName } = {}) =>
      post('/api/branch/delete', { name, confirm: true, ...(force ? { force: true } : {}), ...(confirmName === undefined ? {} : { confirmName }) }, r),
    setUpstream: (name, upstream) => post('/api/branch/upstream', { name, upstream }, r),
    branchDiff: (name) => get('/api/branch/diff', { ...r, name }),
    ai: (hashes) => request('GET', `/api/ai?${new URLSearchParams([['repo', repo], ...hashes.map((hash) => ['hash', hash])])}`),
    aiHook: () => get('/api/ai/hook', r),
    setAiHook: (action) => post('/api/ai/hook', { action }, r),

    worktrees: (withStatus = false) => get('/api/worktrees', { ...r, ...(withStatus ? { status: '1' } : {}) }),
    addWorktree: (body) => post('/api/worktree/add', body, r),
    removeWorktree: (path, confirmName) =>
      post('/api/worktree/remove', { path, confirm: true, ...(confirmName === undefined ? {} : { force: true, confirmName }) }, r),
    lockWorktree: (path, reason) => post('/api/worktree/lock', { path, reason }, r),
    unlockWorktree: (path) => post('/api/worktree/unlock', { path }, r),
    pruneWorktrees: () => post('/api/worktree/prune', { confirm: true }, r),
  };
}

// The token travels in the link because a window opened without an opener gets no copy of sessionStorage;
// the new page removes it from the address bar on load, like the link npm start prints
export function repoWindowUrl(origin, repo, sessionToken) {
  const url = new URL('/', origin);
  url.searchParams.set('repo', repo);
  if (sessionToken) url.searchParams.set('t', sessionToken);
  return url.href;
}

// Returns false when the browser blocked the window
export function openRepoWindow(repo) {
  const features = [
    'popup',
    `width=${window.outerWidth}`,
    `height=${window.outerHeight}`,
    `left=${window.screenX + 32}`,
    `top=${window.screenY + 32}`,
  ].join(',');
  const opened = window.open(repoWindowUrl(window.location.origin, repo, token), '_blank', features);
  if (!opened) return false;
  opened.opener = null;
  return true;
}

export function errorText(error) {
  const ref = error?.requestId ? ` (ref ${error.requestId.slice(0, 8)})` : '';
  return `${error?.message ?? 'Something went wrong'}${ref}`;
}
