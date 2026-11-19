import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { ENV_FILE, expandHome, PROJECT_DIR } from '../server/config.js';

export function upsertEnv(text, key, value) {
  if (/[\r\n]/.test(value)) throw new Error(`${key} must be a single line`);
  const line = `${key}=${value}`;
  const lines = text === '' ? [] : text.replace(/\r?\n$/, '').split(/\r?\n/);
  const index = lines.findIndex((l) => l.startsWith(`${key}=`));
  if (index >= 0) lines[index] = line;
  else lines.push(line);
  return `${lines.join('\n')}\n`;
}

export function readEnvValue(text, key) {
  const line = text.split(/\r?\n/).find((l) => l.startsWith(`${key}=`));
  return line ? line.slice(key.length + 1).trim() : undefined;
}

function argValue(args, name) {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
}

function step(title) {
  console.log(`\n== ${title}`);
}

function run(args) {
  const result = spawnSync(process.execPath, args, { cwd: PROJECT_DIR, stdio: 'inherit' });
  return result.status ?? 1;
}

async function main() {
  const args = process.argv.slice(2);
  const assumeYes = args.includes('--yes');
  const rl = process.stdin.isTTY && !assumeYes ? createInterface({ input: process.stdin, output: process.stdout }) : null;
  const ask = async (question, fallback) => (rl ? (await rl.question(question)).trim() || fallback : fallback);
  const confirm = async (question, fallback) => {
    const answer = (await ask(`${question} [${fallback ? 'Y/n' : 'y/N'}] `, fallback ? 'y' : 'n')).toLowerCase();
    return answer === 'y' || answer === 'yes';
  };

  try {
    const envText = existsSync(ENV_FILE) ? readFileSync(ENV_FILE, 'utf8') : '';

    step('Workspace folder');
    console.log('lazygit-ui lists the repositories in this folder, and clones new ones into it.');
    const current = argValue(args, '--root') ?? readEnvValue(envText, 'LAZYGIT_UI_ROOT') ?? '~/Projects';
    const answer = argValue(args, '--root') ?? (await ask(`Folder [${current}]: `, current));
    const root = resolve(expandHome(answer));

    if (!existsSync(root)) {
      if (!(await confirm(`${root} does not exist. Create it?`, true))) throw new Error('Workspace folder is required.');
      mkdirSync(root, { recursive: true });
    } else if (!statSync(root).isDirectory()) {
      throw new Error(`${root} is not a folder.`);
    }
    writeFileSync(ENV_FILE, upsertEnv(envText, 'LAZYGIT_UI_ROOT', root));
    console.log(`Saved LAZYGIT_UI_ROOT=${root} to .env`);

    step('Build');
    if (run([join(PROJECT_DIR, 'node_modules', 'vite', 'bin', 'vite.js'), 'build', '--logLevel', 'warn']) !== 0) {
      throw new Error('Build failed. Run "npm ci" and try again.');
    }
    console.log('Built dist/');

    step('Doctor');
    const healthy = run([join(PROJECT_DIR, 'scripts', 'doctor.js')]) === 0;
    if (!healthy && !(await confirm('\nThe doctor found problems (see FAIL above). Start anyway?', false))) {
      throw new Error('Fix the problems above, then run setup again or npm start.');
    }

    if (args.includes('--no-start')) {
      console.log('\nSetup done. Start lazygit-ui with: npm start');
      return;
    }
    rl?.close();
    step('Starting lazygit-ui (Ctrl+C to stop; next time just run: npm start)');
    process.exitCode = run([join(PROJECT_DIR, 'server', 'index.js'), '--open']);
  } finally {
    rl?.close();
  }
}

if (process.argv[1] && import.meta.filename === process.argv[1]) {
  try {
    await main();
  } catch (error) {
    console.error(`\nlazygit-ui setup: ${error.message}`);
    process.exitCode = 1;
  }
}
