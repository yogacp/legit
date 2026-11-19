import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { createApp } from './app.js';
import { loadEnv, PROJECT_DIR, readConfig } from './config.js';

function fail(message) {
  process.stderr.write(`lazygit-ui: ${message}\n`);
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
  child.on('error', () => process.stderr.write('lazygit-ui: could not open a browser; open the link above.\n'));
  child.unref();
}

const distDir = join(PROJECT_DIR, 'dist');
if (!existsSync(join(distDir, 'index.html'))) fail('dist/ is missing. Run "npm run build" first (or use "npm start").');

let config;
try {
  loadEnv();
  config = readConfig();
} catch (error) {
  fail(error.message);
}
if (!existsSync(config.root) || !statSync(config.root).isDirectory()) {
  fail(`workspace folder ${config.root} does not exist. Create it, or set LAZYGIT_UI_ROOT in .env (npm run setup does this).`);
}

const token = config.token ?? randomBytes(24).toString('base64url');
const server = createApp({
  root: config.root,
  token,
  hosts: config.hosts,
  distDir,
  cloneProtocols: config.cloneProtocols,
  cloneTimeoutMs: config.cloneTimeoutMs,
});

server.on('error', (error) => {
  fail(error.code === 'EADDRINUSE' ? `port ${config.port} is already in use. Is lazygit-ui already running?` : error.message);
});

server.listen(config.port, config.host, () => {
  const url = `http://127.0.0.1:${config.publicPort}/?t=${token}`;
  process.stdout.write(`lazygit-ui serving workspace ${config.root}\nOpen: ${url}\n`);
  if (config.open) openBrowser(url);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    server.stopClones();
    server.close(() => process.exit(0));
    server.closeAllConnections();
  });
}
