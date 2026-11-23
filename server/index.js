import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { createApp } from './app.js';
import { DATA_DIR, ENV_FILE, loadEnv, PROJECT_DIR, readConfig } from './config.js';
import { findRunning, removeSession, sessionPath, writeSession } from './session.js';

function fail(message) {
  process.stderr.write(`legit: ${message}\n`);
  process.exit(1);
}

function openBrowser(url) {
  const [cmd, args] =
    process.platform === 'darwin'
      ? ['open', [url]]
      : process.platform === 'win32'
        ? ['rundll32', ['url.dll,FileProtocolHandler', url]]
        : ['xdg-open', [url]];
  const child = spawn(cmd, args, { detached: true, stdio: 'ignore', windowsHide: true });
  child.on('error', () => process.stderr.write('legit: could not open a browser; open the link above.\n'));
  child.unref();
}

function banner(title, url, footer) {
  process.stdout.write(`\n  ${title}\n\n  ${url}\n\n${footer ? `  ${footer}\n\n` : ''}`);
}

const distDir = join(PROJECT_DIR, 'dist');
if (!existsSync(join(distDir, 'index.html'))) fail('dist/ is missing. Run "npm run build" first (or use "npm start").');

// A root from the real environment (Docker, the shell) or the command line is fixed; one from .env can be changed in the UI
const rootFromEnvironment = Boolean(process.env.LEGIT_ROOT || process.env.LAZYGIT_UI_ROOT);
let config;
try {
  if (DATA_DIR !== PROJECT_DIR) mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
  loadEnv();
  config = readConfig();
} catch (error) {
  fail(error.message);
}
const rootLocked = config.rootFromArgs || rootFromEnvironment;
let root = config.root;
if (root && (!existsSync(root) || !statSync(root).isDirectory())) {
  if (rootLocked) fail(`workspace folder ${root} does not exist.`);
  process.stderr.write(`legit: workspace folder ${root} from .env does not exist; choose another one in the browser.\n`);
  root = null;
}

const token = config.token ?? randomBytes(24).toString('base64url');
const url = `http://localhost:${config.publicPort}/?t=${token}`;
const session = sessionPath(DATA_DIR, config.port);
const server = createApp({
  root,
  rootLocked,
  envFile: ENV_FILE,
  token,
  hosts: config.hosts,
  distDir,
  cloneProtocols: config.cloneProtocols,
  cloneTimeoutMs: config.cloneTimeoutMs,
  dataDir: DATA_DIR,
  canOpen: ['127.0.0.1', '::1', 'localhost'].includes(config.host),
  hostedEnabled: process.env.LEGIT_EXIT_WITH_STDIN === '1',
});

server.on('error', async (error) => {
  if (error.code !== 'EADDRINUSE') fail(error.message);
  const running = await findRunning(session, config.port);
  if (running) {
    banner('Legit is already running', running.url, 'Stop it with Ctrl+C in the terminal where it started.');
    if (config.open) openBrowser(running.url);
    process.exit(0);
  }
  fail(`port ${config.port} is already in use by another program. Stop it (find it with: lsof -i :${config.port}), or set PORT in .env.`);
});

server.listen(config.port, config.host, () => {
  try {
    writeSession(session, { url, token, port: config.port, pid: process.pid, startedAt: new Date().toISOString() });
  } catch (error) {
    // The Docker image has a read-only filesystem; the link is still printed below
    process.stderr.write(`legit: could not save ${session} (${error.code ?? error.message}); a second npm start will not find this server.\n`);
  }
  banner(root ? `Legit is running · workspace ${root}` : 'Legit is running · choose your workspace folder in the browser', url, 'Press Ctrl+C to stop.');
  if (config.open) openBrowser(url);
});

const cleanup = () => removeSession(session, token);
let stopping = false;
function shutdown() {
  if (stopping) return;
  stopping = true;
  cleanup();
  server.stopClones();
  server.close(() => process.exit(0));
  server.closeAllConnections();
}
process.on('exit', cleanup);
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, shutdown);
// The desktop app holds the server's stdin open; when the app quits or crashes the pipe closes and the server follows
if (process.env.LEGIT_EXIT_WITH_STDIN === '1') {
  process.stdin.on('end', shutdown);
  process.stdin.on('close', shutdown);
  // Connected hosted accounts arrive here as one JSON message per line, only from the app that started this server
  let pending = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => {
    pending += chunk;
    for (let newline = pending.indexOf('\n'); newline >= 0; newline = pending.indexOf('\n')) {
      server.hosted.accept(pending.slice(0, newline).trim());
      pending = pending.slice(newline + 1);
    }
    if (pending.length > 65_536) pending = '';
  });
  process.stdin.resume();
}
