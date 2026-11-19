import { randomBytes } from 'node:crypto';
import { existsSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from './app.js';
import { git } from './git.js';

const MIN_TOKEN_LENGTH = 16;

function fail(message) {
  process.stderr.write(`lazygit-ui: ${message}\n`);
  process.exit(1);
}

const distDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'dist');
if (!existsSync(join(distDir, 'index.html'))) fail('dist/ is missing. Run "npm run build" first (or use "npm start").');

const requested = resolve(process.argv[2] ?? process.env.REPO ?? process.cwd());
let repo;
try {
  repo = (await git(realpathSync(requested), ['rev-parse', '--show-toplevel'])).stdout.trim();
} catch {
  fail(`${requested} is not a git repository`);
}

const host = process.env.HOST ?? '127.0.0.1';
const port = Number(process.env.PORT ?? 4317);
if (!Number.isInteger(port) || port < 1 || port > 65535) fail('PORT must be an integer between 1 and 65535');

const publicPort = Number(process.env.PUBLIC_PORT ?? port);
const hosts = new Set(
  (process.env.ALLOWED_HOSTS ?? `127.0.0.1:${port},localhost:${port}`)
    .split(',')
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean),
);

const configuredToken = process.env.LAZYGIT_UI_TOKEN;
if (configuredToken && configuredToken.length < MIN_TOKEN_LENGTH) {
  fail(`LAZYGIT_UI_TOKEN must be at least ${MIN_TOKEN_LENGTH} characters`);
}
const token = configuredToken || randomBytes(24).toString('base64url');

const server = createApp({ repo, token, hosts, distDir });
server.listen(port, host, () => {
  process.stdout.write(`lazygit-ui serving ${repo}\nOpen: http://127.0.0.1:${publicPort}/?t=${token}\n`);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => server.close(() => process.exit(0)));
}
