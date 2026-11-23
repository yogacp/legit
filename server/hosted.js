import { parseCloneUrl } from './clone.js';
import { HttpError, one } from './validate.js';

const KINDS = new Set(['gitlab', 'github']);
const TIMEOUT_MS = 15_000;
const MAX_BODY = 2 * 1024 * 1024;
const MAX_LINE = 4096;
const PER_PAGE = 50;
const ACCOUNT_ID = /^(gitlab|github):[a-z0-9.-]+(:\d{1,5})?$/;
const TOKEN = /^[\x21-\x7e]{1,512}$/;
const GITHUB_API = 'https://api.github.com';

const cut = (value, max) => (typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, max) : '');

// The address of an account's API: GitHub has one, GitLab is the origin the user named (https only, no login, no path)
export function accountOrigin(kind, url) {
  if (!KINDS.has(kind)) return null;
  if (kind === 'github') return GITHUB_API;
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  const bare = parsed.pathname === '/' && parsed.search === '' && parsed.hash === '';
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || !bare || !/^[a-z0-9.-]+$/i.test(parsed.hostname)) return null;
  return parsed.origin;
}

// GitHub's API lives on another host than its repositories
const cloneHostOf = (account) => (account.kind === 'github' ? 'github.com' : account.host.toLowerCase());

export const accountId = (kind, origin) => `${kind}:${new URL(origin).host}`;

// What the desktop app keeps for each connected account lives in the system keychain; this server only holds it
// in memory, handed over on its standard input by the app. Tokens never arrive over HTTP and are never written down.
export function createHosted({ fetchImpl = globalThis.fetch, enabled = false } = {}) {
  const accounts = new Map();

  function accept(line) {
    if (!enabled || typeof line !== 'string' || line.length > MAX_LINE) return false;
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      return false;
    }
    if (message?.op === 'forget' && typeof message.id === 'string' && ACCOUNT_ID.test(message.id)) {
      accounts.delete(message.id);
      return true;
    }
    if (message?.op !== 'account') return false;
    const origin = accountOrigin(message.kind, message.url);
    if (!origin || typeof message.token !== 'string' || !TOKEN.test(message.token)) return false;
    const id = accountId(message.kind, origin);
    if (message.id !== id) return false;
    accounts.set(id, { id, kind: message.kind, origin, host: new URL(origin).host, token: message.token });
    return true;
  }

  function find(id) {
    const account = typeof id === 'string' ? accounts.get(id) : undefined;
    if (!account) throw new HttpError(404, 'That account is not connected');
    return account;
  }

  function headers(account) {
    const common = { 'user-agent': 'Legit', accept: 'application/json' };
    if (account.kind === 'github') {
      return { ...common, authorization: `Bearer ${account.token}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28' };
    }
    return { ...common, 'private-token': account.token };
  }

  // One call to the host. A redirect is an error, so the token can never follow one to another place.
  async function call(account, path) {
    let response;
    try {
      response = await fetchImpl(`${account.origin}${path}`, { method: 'GET', headers: headers(account), redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch {
      throw new HttpError(502, `Could not reach ${account.host}`);
    }
    if (response.status === 401 || response.status === 403) throw new HttpError(401, `${account.host} did not accept the token`);
    if (response.status >= 300) throw new HttpError(502, `${account.host} answered with an unexpected status (${response.status})`);
    const length = Number(response.headers.get('content-length') ?? 0);
    if (length > MAX_BODY) throw new HttpError(502, `${account.host} sent too much data`);
    let text;
    try {
      text = await response.text();
    } catch {
      throw new HttpError(502, `Could not read the answer of ${account.host}`);
    }
    if (text.length > MAX_BODY) throw new HttpError(502, `${account.host} sent too much data`);
    try {
      return { body: JSON.parse(text), headers: response.headers };
    } catch {
      throw new HttpError(502, `${account.host} did not answer with JSON`);
    }
  }

  // Only plain data about a repository reaches the page, and only addresses the clone check accepts
  function repoOf(raw, kind) {
    const https = kind === 'github' ? raw?.clone_url : raw?.http_url_to_repo;
    const ssh = kind === 'github' ? raw?.ssh_url : raw?.ssh_url_to_repo;
    const safe = (url) => {
      try {
        return parseCloneUrl(url).url;
      } catch {
        return null;
      }
    };
    const fullName = cut(kind === 'github' ? raw?.full_name : raw?.path_with_namespace, 200);
    const httpsUrl = safe(https);
    if (!fullName || !httpsUrl) return null;
    return {
      name: cut(raw?.name, 100) || fullName.split('/').pop(),
      fullName,
      description: cut(raw?.description, 300),
      private: kind === 'github' ? raw?.private === true : raw?.visibility === 'private',
      updatedAt: cut(kind === 'github' ? raw?.pushed_at : raw?.last_activity_at, 40),
      httpsUrl,
      sshUrl: safe(ssh),
    };
  }

  return {
    accept,
    available: () => enabled,

    // Never the token. cloneHost is the host a clone address needs to use this account.
    list: () => [...accounts.values()].map((account) => ({ id: account.id, kind: account.kind, host: account.host, cloneHost: cloneHostOf(account) })),

    // For the askpass broker only: the account a clone address belongs to, and (inside this process) its token
    accountForCloneHost(authority) {
      const wanted = typeof authority === 'string' ? authority.toLowerCase() : '';
      const account = [...accounts.values()].find((a) => cloneHostOf(a) === wanted);
      return account ? { id: account.id, kind: account.kind, host: account.host } : null;
    },
    credential(id) {
      const account = typeof id === 'string' ? accounts.get(id) : undefined;
      return account ? { kind: account.kind, token: account.token } : null;
    },

    async verify(id) {
      const account = find(id);
      const { body } = await call(account, account.kind === 'github' ? '/user' : '/api/v4/user');
      const username = cut(account.kind === 'github' ? body?.login : body?.username, 100);
      if (!username) throw new HttpError(502, `${account.host} did not say who the token belongs to`);
      return { id: account.id, username, name: cut(body?.name, 100) };
    },

    async repos(id, { search = '', page = 1 } = {}) {
      const account = find(id);
      const query = cut(search, 100).trim();
      const number = Number.isInteger(page) && page >= 1 && page <= 1000 ? page : 1;
      let path;
      if (account.kind === 'github') {
        path = `/user/repos?per_page=${PER_PAGE}&page=${number}&sort=pushed&affiliation=owner,collaborator,organization_member`;
      } else {
        path = `/api/v4/projects?membership=true&simple=true&order_by=last_activity_at&per_page=${PER_PAGE}&page=${number}${query ? `&search=${encodeURIComponent(query)}` : ''}`;
      }
      const { body, headers: responseHeaders } = await call(account, path);
      if (!Array.isArray(body)) throw new HttpError(502, `${account.host} did not send a list`);
      let repos = body.map((raw) => repoOf(raw, account.kind)).filter(Boolean);
      // GitHub has no search for one's own repositories, so the page is filtered here
      if (account.kind === 'github' && query) repos = repos.filter((r) => r.fullName.toLowerCase().includes(query.toLowerCase()));
      const next = account.kind === 'github' ? /<[^>]*[?&]page=(\d+)[^>]*>;\s*rel="next"/.exec(responseHeaders.get('link') ?? '')?.[1] : responseHeaders.get('x-next-page');
      return { repos, nextPage: next && /^\d{1,4}$/.test(next) ? Number(next) : null };
    },
  };
}

export function hostedRoutes({ hosted }) {
  return {
    'GET /api/hosted/accounts': async () => ({ available: hosted.available(), accounts: hosted.list() }),
    'GET /api/hosted/verify': async ({ query }) => hosted.verify(one(query, 'account')),
    'GET /api/hosted/repos': async ({ query }) => {
      const page = query.has('page') ? Number(one(query, 'page')) : 1;
      return hosted.repos(one(query, 'account'), { search: query.has('q') ? one(query, 'q') : '', page });
    },
  };
}
