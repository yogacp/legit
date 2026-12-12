import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { stat, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { extname, join, resolve, sep } from 'node:path';
import { createAgentLogs, defaultAgentLogDir } from './agent-logs.js';
import { DEFAULT_HOOK } from './ai.js';
import { createRoutes } from './api.js';
import { createHosted, hostedRoutes } from './hosted.js';
import { sshHostRoutes } from './ssh-hosts.js';
import { sshKeysRoutes } from './ssh-keys.js';
import { createSettings } from './settings.js';
import { projectRoutes, systemOpener } from './open.js';
import { createAskpass } from './askpass.js';
import { workspaceDirsRoutes } from './workspace-dirs.js';
import { createCloner, DEFAULT_PROTOCOLS } from './clone.js';
import { parseGitVersion, repoChecks, systemChecks } from './doctor.js';
import { git } from './git.js';
import { createJobRunner } from './jobs.js';
import { checkRequest } from './security.js';
import { HttpError, one } from './validate.js';
import { createWorkspace } from './workspace.js';
import { createRootManager } from './workspace-root.js';
import { PROJECT_DIR } from './config.js';

const VERSION = '0.1.2';
const REPO_ROUTE_KEYS = new Set(Object.keys(createRoutes('.')));

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.json': 'application/json; charset=utf-8',
};

const SECURITY_HEADERS = {
  'content-security-policy':
    "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'no-referrer',
  'cross-origin-resource-policy': 'same-origin',
};

const MAX_BODY_BYTES = 1024 * 1024;

const defaultLog = (entry) =>
  process.stdout.write(`${JSON.stringify({ ts: new Date().toISOString(), service: 'legit', ...entry })}\n`);

async function readJson(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new HttpError(413, 'Request body too large');
    chunks.push(chunk);
  }
  if (size === 0) return {};
  let parsed;
  try {
    parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new HttpError(400, 'Body is not valid JSON');
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new HttpError(400, 'Body must be a JSON object');
  }
  return parsed;
}

export function createApp({
  root: workspaceRoot = null,
  rootLocked = false,
  home = homedir(),
  envFile = null,
  token,
  hosts,
  distDir,
  log = defaultLog,
  cloneProtocols = DEFAULT_PROTOCOLS,
  cloneTimeoutMs,
  sharedPlaces = null,
  dataDir = null,
  agentLogDir = defaultAgentLogDir(),
  aiHook = DEFAULT_HOOK(PROJECT_DIR),
  // Starting a browser, file manager or terminal only makes sense when the server runs on the computer in front of the user
  canOpen = false,
  opener = canOpen ? systemOpener : null,
  // The desktop app hands connected hosted accounts over on stdin; elsewhere there are none
  hostedEnabled = false,
  fetchImpl,
}) {
  let workspace = workspaceRoot ? createWorkspace(workspaceRoot) : null;
  // Asked once per server start; git does not change while Legit runs
  let gitVersion = null;
  const readGitVersion = () =>
    (gitVersion ??= git(home, ['--version'], { raw: true })
      .then((result) => parseGitVersion(result.stdout)?.join('.') ?? null)
      .catch(() => null));
  const rootManager = createRootManager({ home, locked: rootLocked, envFile, sharedPlaces });
  const requireWorkspace = () => {
    if (!workspace) throw new HttpError(409, 'Choose a workspace folder first');
    return workspace;
  };
  const runner = createJobRunner({ timeoutMs: cloneTimeoutMs, log });
  const hosted = createHosted({ enabled: hostedEnabled, fetchImpl });
  const askpass = createAskpass({ log });
  const cloner = createCloner({ getWorkspace: requireWorkspace, protocols: cloneProtocols, runner, hosted, askpass });
  const repoRoutes = new Map();
  const settings = createSettings({ store: dataDir ? join(dataDir, '.legit') : null });
  const agentLogs = createAgentLogs({ dir: agentLogDir, store: dataDir ? join(dataDir, '.legit') : null, log });

  const globalRoutes = {
    'GET /api/meta': async () => ({
      version: VERSION,
      root: workspace ? rootManager.display(workspace.root) : null,
      rootPath: workspace?.root ?? null,
      rootLocked,
      protocols: cloneProtocols,
      node: process.versions.node,
      git: await readGitVersion(),
      dataDir,
    }),
    'GET /api/repos': async () => ({ repos: await requireWorkspace().list() }),
    'GET /api/doctor': async ({ query }) => {
      const system = await systemChecks({ root: workspace?.root ?? null });
      if (!query.has('repo')) return { system, repo: null };
      const repo = await requireWorkspace().resolveRepo(one(query, 'repo'));
      return { system, repo: await repoChecks(repo, { deep: query.get('deep') === '1' }) };
    },
    'GET /api/fs/dirs': async ({ query }) => rootManager.browse(query.has('path') ? one(query, 'path') : null),
    'GET /api/fs/suggestions': async () => ({ home: rootManager.home, suggestions: rootManager.suggestions() }),
    'POST /api/fs/mkdir': async ({ body }) => rootManager.mkdir(body.parent, body.name),
    'POST /api/workspace': async ({ body }) => {
      if (runner.status().status === 'running') throw new HttpError(409, 'Wait for the running clone, fetch, pull or push to finish');
      const real = rootManager.set(body.path);
      workspace = createWorkspace(real);
      repoRoutes.clear();
      log({ level: 'info', event: 'workspace_changed' });
      return { root: rootManager.display(real), rootPath: real };
    },
    ...hostedRoutes({ hosted }),
    ...workspaceDirsRoutes({ getWorkspace: requireWorkspace, display: (p) => rootManager.display(p) }),
    ...sshKeysRoutes({ home, canOpen, opener, hosted, askpass, log }),
    ...sshHostRoutes({ home, canOpen, fetchImpl, log }),
    ...projectRoutes({ opener }),
    'GET /api/settings': async () => settings.get(),
    'POST /api/settings': async ({ body }) => settings.update(body),
    'GET /api/ai/agent-logs': async () => agentLogs.status(),
    'POST /api/ai/agent-logs': async ({ body }) => {
      if (typeof body.enabled !== 'boolean') throw new HttpError(400, 'enabled must be true or false');
      agentLogs.setEnabled(body.enabled);
      log({ level: 'info', event: 'agent_logs_setting', enabled: body.enabled });
      return agentLogs.status();
    },
    'GET /api/job': async () => runner.status(),
    'POST /api/job/cancel': async () => runner.cancel(),
    'GET /api/clone': async () => runner.status(),
    'POST /api/clone': async ({ body }) => cloner.start(body),
    'POST /api/clone/cancel': async () => runner.cancel(),
  };

  async function findHandler(method, pathname, query) {
    const key = `${method} ${pathname}`;
    if (Object.hasOwn(globalRoutes, key)) return globalRoutes[key];
    if (REPO_ROUTE_KEYS.has(key)) {
      const repo = await requireWorkspace().resolveRepo(one(query, 'repo'));
      if (!repoRoutes.has(repo)) repoRoutes.set(repo, createRoutes(repo, { runner, protocols: cloneProtocols, workspace: requireWorkspace(), agentLogs, hook: aiHook, opener, canOpen, settings, hosted, askpass, log }));
      return repoRoutes.get(repo)[key];
    }
    const known = [...Object.keys(globalRoutes), ...REPO_ROUTE_KEYS].some((k) => k.split(' ')[1] === pathname);
    throw new HttpError(known ? 405 : 404, known ? 'Method not allowed' : 'Not found');
  }

  const root = resolve(distDir);

  async function serveStatic(req, pathname) {
    if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'Method not allowed');
    let relative;
    try {
      relative = decodeURIComponent(pathname);
    } catch {
      throw new HttpError(400, 'Bad path');
    }
    if (relative.includes('\0')) throw new HttpError(400, 'Bad path');
    const file = resolve(root, `.${relative === '/' ? '/index.html' : relative}`);
    if (!file.startsWith(root + sep)) throw new HttpError(404, 'Not found');
    const info = await stat(file).catch(() => null);
    if (!info?.isFile()) throw new HttpError(404, 'Not found');
    return {
      body: await readFile(file),
      headers: {
        'content-type': MIME[extname(file)] ?? 'application/octet-stream',
        'cache-control': pathname.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
      },
    };
  }

  const server = http.createServer(async (req, res) => {
    const requestId = randomUUID();
    const started = performance.now();
    let status = 500;
    let pathname = '-';

    const sendDownload = async ({ filename, type, body: content, stream }) => {
      const headers = {
        'content-type': type,
        'content-disposition': `attachment; filename="${filename.replace(/[^A-Za-z0-9._-]/g, '_')}"`,
        'cache-control': 'no-store',
      };
      if (!stream) return send(200, content, headers);
      status = 200;
      res.writeHead(200, { ...SECURITY_HEADERS, 'x-request-id': requestId, ...headers });
      const child = stream();
      res.on('close', () => child.exitCode === null && child.kill('SIGTERM'));
      child.stdout.pipe(res);
      await new Promise((done) => {
        child.on('error', () => (res.destroy(), done()));
        child.on('close', (code) => {
          if (code !== 0) res.destroy();
          done();
        });
      });
    };

    const send = (code, body, headers = {}) => {
      status = code;
      res.writeHead(code, { ...SECURITY_HEADERS, 'x-request-id': requestId, ...headers });
      res.end(req.method === 'HEAD' ? undefined : body);
    };
    const sendJson = (code, payload) =>
      send(code, JSON.stringify(payload), {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
      });

    try {
      if (!req.url?.startsWith('/') || req.url.startsWith('//')) throw new HttpError(400, 'Bad request target');
      const url = new URL(req.url, 'http://localhost');
      pathname = url.pathname;

      const blocked = checkRequest({ method: req.method, headers: req.headers, pathname }, { token, hosts });
      if (blocked) throw new HttpError(blocked.status, blocked.message);

      if (pathname === '/healthz') {
        send(200, 'ok', { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
      } else if (pathname.startsWith('/api/')) {
        const handler = await findHandler(req.method, pathname, url.searchParams);
        const body = req.method === 'POST' ? await readJson(req) : {};
        const result = await handler({ query: url.searchParams, body });
        if (result?.download) await sendDownload(result.download);
        else sendJson(200, result);
      } else {
        const file = await serveStatic(req, pathname);
        send(200, file.body, file.headers);
      }
    } catch (error) {
      if (error instanceof HttpError) {
        sendJson(error.status, { ...error.details, error: error.message, requestId });
      } else {
        log({ level: 'error', event: 'unhandled_error', request_id: requestId, message: String(error?.message ?? error) });
        sendJson(500, { error: 'Internal error', requestId });
      }
    } finally {
      log({
        level: status >= 500 ? 'error' : 'info',
        event: 'request',
        request_id: requestId,
        method: req.method,
        path: pathname,
        status,
        duration_ms: Math.round(performance.now() - started),
      });
    }
  });

  server.on('close', () => {
    runner.shutdown();
    askpass.close();
  });
  server.stopClones = () => runner.shutdown();
  server.hosted = hosted;
  return server;
}
