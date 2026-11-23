#!/usr/bin/env node
// Checks, on the system it runs on, the pieces that let Legit hand a token or a passphrase to git and ssh without a command
// line, an environment variable or a file: the helper program, the broker behind it, git calling it, and ssh-add and
// ssh-keygen calling it. Meant to be run on Windows (the code there is off by default until this passes) but runs anywhere.
//
//   npm run verify:windows
//
// Every secret used here is made up for this run and is never printed. Nothing of the user's is touched: no real ~/.ssh,
// no known_hosts, no real key; the throwaway keys live in a temp folder and are removed from the agent again.
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, existsSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAskpass, programPathAllowed } from '../server/askpass.js';

process.env.LEGIT_WINDOWS_ASKPASS = '1';
const WINDOWS = process.platform === 'win32';
const FAKE_TOKEN = `verify-${randomBytes(12).toString('hex')}`;
const FAKE_PASSPHRASE = `pp-${randomBytes(12).toString('hex')}`;
const EXACT_PROMPT = "Password for 'https://oauth2@127.0.0.1:1': ";
const results = [];

const scrub = (text) => String(text ?? '').replaceAll(FAKE_TOKEN, '***').replaceAll(FAKE_PASSPHRASE, '***');
const note = (status, step, detail) => {
  results.push({ status, step, detail: scrub(detail) });
  console.log(`${status}  ${step}  ${scrub(detail)}`);
};
const info = (text) => console.log(`INFO  ${scrub(text)}`);

function run(command, args, { env = {}, timeout = 20_000, verbatim = false } = {}) {
  return new Promise((resolve) => {
    execFile(command, args, { env: { ...process.env, ...env }, timeout, windowsHide: true, windowsVerbatimArguments: verbatim, encoding: 'utf8' }, (error, stdout, stderr) => {
      resolve({ code: error ? (typeof error.code === 'number' ? error.code : 1) : 0, missing: error?.code === 'ENOENT', stdout: stdout ?? '', stderr: stderr ?? '' });
    });
  });
}

const samePath = (a, b) => {
  const norm = (p) => (WINDOWS ? p.replaceAll('\\', '/').toLowerCase() : p);
  return norm(a) === norm(b);
};

async function step(name, work) {
  try {
    const { status, detail } = await work();
    note(status, name, detail);
  } catch (error) {
    note('FAIL', name, `error: ${error?.message ?? error}`);
  }
}

// What git or ssh does for a question: run the program with the question as its only argument
const ask = (program, prompt, env, how = 'direct') => {
  if (how === 'direct') return run(program, [prompt], { env });
  const target = how === 'forward' ? program.replaceAll('\\', '/') : program;
  return run('cmd.exe', ['/d', '/s', '/c', `""${target}" "${prompt}""`], { env, verbatim: true });
};

const gitEnvFor = (grant, dir, program) => ({
  ...grant.env,
  GIT_ASKPASS: program,
  GIT_TERMINAL_PROMPT: '0',
  GIT_CONFIG_GLOBAL: join(dir, 'gitconfig'),
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_COUNT: '1',
  GIT_CONFIG_KEY_0: 'credential.helper',
  GIT_CONFIG_VALUE_0: '',
});

async function main() {
  const broker = createAskpass();
  const work = mkdtempSync(join(tmpdir(), 'legit-verify-'));
  writeFileSync(join(work, 'gitconfig'), '');
  let agentRunning = false;
  try {
    await step('1 environment', async () => {
      const git = await run('git', ['--version']);
      const ssh = await run('ssh', ['-V']);
      const tools = {};
      for (const tool of ['ssh-keygen', 'ssh-add', 'ssh-keyscan']) tools[tool] = !(await run(tool, ['-?'])).missing;
      const agent = await run('ssh-add', ['-l']);
      agentRunning = agent.code === 0 || agent.code === 1;
      const probe = join(tmpdir(), 'legit-ap-xxxxxx', WINDOWS ? 'ask.cmd' : 'ask.sh');
      const pathOk = programPathAllowed(probe);
      const missing = [git.missing && 'git', ...Object.entries(tools).filter(([, found]) => !found).map(([name]) => name)].filter(Boolean);
      const detail = [
        `${process.platform}/${process.arch}`,
        `node ${process.version}`,
        git.missing ? 'git missing' : git.stdout.trim(),
        ssh.missing ? 'ssh missing' : (ssh.stderr || ssh.stdout).trim().split('\n')[0],
        `temp folder ${pathOk ? 'usable' : 'NOT usable'}`,
        `ssh-agent ${agentRunning ? 'running' : 'not running'}`,
      ].join('; ');
      if (!agentRunning) {
        info(WINDOWS ? 'ssh-agent is not running. To start it, in PowerShell as Administrator: Set-Service ssh-agent -StartupType Manual; Start-Service ssh-agent (this script does not change the system)' : 'ssh-agent is not running (start one: eval "$(ssh-agent -s)")');
      }
      if (!pathOk) info(`The temp folder (${tmpdir()}) has characters the helper cannot use. Set TEMP and TMP to a folder without spaces or special characters and run again.`);
      if (git.missing || !pathOk) return { status: 'FAIL', detail: `${detail}${missing.length ? `; missing: ${missing.join(', ')}` : ''}` };
      return { status: 'PASS', detail: `${detail}${missing.length ? `; missing (ssh steps will fail): ${missing.join(', ')}` : ''}` };
    });

    await step('2 broker round trip', async () => {
      const grant = await broker.issue({ purpose: 'verify', answer: (prompt) => (prompt === EXACT_PROMPT ? { value: FAKE_TOKEN } : { refuse: 'prompt' }) });
      const hows = WINDOWS ? ['direct', 'cmd', 'forward'] : ['direct'];
      const shown = [];
      let required = false;
      for (const how of hows) {
        const answer = await ask(grant.program, EXACT_PROMPT, grant.env, how);
        const ok = answer.code === 0 && answer.stdout.trim() === FAKE_TOKEN;
        shown.push(`${how}=${ok ? 'ok' : 'fails'}`);
        // on Windows git runs the program through a shell, so cmd.exe is the route that has to work; a bare execFile of a .cmd may not
        if (how === (WINDOWS ? 'cmd' : 'direct')) required = ok;
      }
      const wrongNonce = await ask(grant.program, EXACT_PROMPT, { ...grant.env, LEGIT_ASKPASS_NONCE: '0'.repeat(32) }, WINDOWS ? 'cmd' : 'direct');
      const otherPrompt = await ask(grant.program, "Password for 'https://oauth2@evil.example': ", grant.env, WINDOWS ? 'cmd' : 'direct');
      const refused = (r) => r.code !== 0 && r.stdout.trim() === '';
      const refusals = refused(wrongNonce) && refused(otherPrompt);
      grant.revoke();
      return { status: required && refusals ? 'PASS' : 'FAIL', detail: `${shown.join(' ')}; wrong code ${refused(wrongNonce) ? 'refused' : 'ANSWERED'}; other host ${refused(otherPrompt) ? 'refused' : 'ANSWERED'}` };
    });

    await step('3 git calls the helper', async () => {
      const wanted = `Basic ${Buffer.from(`oauth2:${FAKE_TOKEN}`).toString('base64')}`;
      let sawBasic = false;
      const server = http.createServer((req, res) => {
        if (req.headers.authorization !== wanted) {
          res.writeHead(401, { 'www-authenticate': 'Basic realm="verify"' });
          return res.end('denied');
        }
        sawBasic = true;
        res.writeHead(200, { 'content-type': 'text/plain' });
        return res.end(req.url.endsWith('/HEAD') ? 'ref: refs/heads/main\n' : `${'a'.repeat(40)}\trefs/heads/main\n`);
      });
      await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
      try {
        const { port } = server.address();
        const host = `127.0.0.1:${port}`;
        const answers = new Map();
        const grant = await broker.issue({
          purpose: 'verify',
          answer: (prompt) => {
            const match = new RegExp(`^(Username|Password) for 'http://(?:[^@'/]+@)?${host.replace('.', '\\.')}': ?$`).exec(prompt);
            if (!match) return { refuse: 'prompt' };
            answers.set(match[1], (answers.get(match[1]) ?? 0) + 1);
            if (answers.get(match[1]) > 4) return { refuse: 'limit' };
            return { value: match[1] === 'Username' ? 'oauth2' : FAKE_TOKEN };
          },
        });
        const tried = [];
        for (const style of WINDOWS ? ['backslash', 'forward'] : ['as is']) {
          sawBasic = false;
          const program = style === 'forward' ? grant.program.replaceAll('\\', '/') : grant.program;
          const out = await run('git', ['ls-remote', `http://${host}/x.git`], { env: gitEnvFor(grant, work, program), timeout: 40_000 });
          tried.push({ style, ok: out.code === 0 && sawBasic && out.stdout.includes('refs/heads/main') });
        }
        grant.revoke();
        const ok = tried.some((t) => t.ok);
        return { status: ok ? 'PASS' : 'FAIL', detail: tried.map((t) => `${t.style} path ${t.ok ? 'ok' : 'fails'}`).join(', ') };
      } finally {
        server.closeAllConnections?.();
        await new Promise((resolve) => server.close(resolve));
      }
    });

    // ssh-keygen -N puts the passphrase on a command line: fine here, the key is a throwaway in a temp folder
    await step('4 ssh-add calls the helper', async () => {
      if (!agentRunning) return { status: 'SKIP', detail: 'no ssh-agent is running (see the note above)' };
      const keyDir = mkdtempSync(join(work, 'key-'));
      const key = join(keyDir, 'k');
      try {
        const made = await run('ssh-keygen', ['-q', '-t', 'ed25519', '-N', FAKE_PASSPHRASE, '-C', 'legit-verify', '-f', key]);
        if (made.code !== 0) return { status: 'FAIL', detail: 'could not create the throwaway key' };
        const grant = await broker.issue({
          purpose: 'verify',
          answer: (prompt) => {
            const match = /^Enter passphrase for (?:"(.*)"|(.*)): ?$/.exec(prompt);
            return match && samePath(match[1] ?? match[2], key) ? { value: FAKE_PASSPHRASE } : { refuse: 'prompt' };
          },
        });
        const added = await run('ssh-add', [key], { env: { ...grant.env, SSH_ASKPASS: grant.program, SSH_ASKPASS_REQUIRE: 'force'}, timeout: 30_000 });
        grant.revoke();
        const ok = added.code === 0 && /Identity added/i.test(`${added.stdout}${added.stderr}`);
        return { status: ok ? 'PASS' : 'FAIL', detail: ok ? 'the key was added without a prompt on the terminal' : `ssh-add exited ${added.code} (needs OpenSSH 8.4 or newer for SSH_ASKPASS_REQUIRE)` };
      } finally {
        await run('ssh-add', ['-d', key]);
        rmSync(keyDir, { recursive: true, force: true });
      }
    });

    await step('5 ssh-keygen calls the helper', async () => {
      const keyDir = mkdtempSync(join(work, 'gen-'));
      const key = join(keyDir, 'k');
      try {
        const grant = await broker.issue({
          purpose: 'verify',
          answer: (prompt) => {
            const first = /^Enter passphrase(?: for "?(.*?)"?)? \(empty for no passphrase\): ?$/.exec(prompt);
            if (first) return first[1] === undefined || samePath(first[1], key) ? { value: FAKE_PASSPHRASE } : { refuse: 'path' };
            return /^Enter same passphrase again: ?$/.test(prompt) ? { value: FAKE_PASSPHRASE } : { refuse: 'prompt' };
          },
        });
        const made = await run('ssh-keygen', ['-q', '-t', 'ed25519', '-C', 'legit-verify', '-f', key], { env: { ...grant.env, SSH_ASKPASS: grant.program, SSH_ASKPASS_REQUIRE: 'force'}, timeout: 30_000 });
        grant.revoke();
        if (made.code !== 0 || !existsSync(key)) return { status: 'FAIL', detail: `ssh-keygen exited ${made.code} and made no key (needs OpenSSH 8.4 or newer for SSH_ASKPASS_REQUIRE)` };
        const opened = await run('ssh-keygen', ['-y', '-P', FAKE_PASSPHRASE, '-f', key]);
        const encrypted = (await run('ssh-keygen', ['-y', '-P', '', '-f', key])).code !== 0;
        const ok = opened.code === 0 && opened.stdout.startsWith('ssh-ed25519') && encrypted;
        return { status: ok ? 'PASS' : 'FAIL', detail: ok ? 'the key was created and is protected by the passphrase' : 'the key was created but is not protected by the passphrase' };
      } finally {
        rmSync(keyDir, { recursive: true, force: true });
      }
    });
  } finally {
    broker.close();
    rmSync(work, { recursive: true, force: true });
  }

  const failed = results.filter((r) => r.status === 'FAIL').length;
  console.log('\n----- summary (safe to paste into a bug report) -----');
  console.log(`legit verify-windows-askpass  ${process.platform}/${process.arch}  node ${process.version}`);
  for (const r of results) console.log(`${r.status}  ${r.step}  ${r.detail}`);
  console.log(`${failed === 0 ? 'No step failed.' : `${failed} step(s) failed.`} Passed: ${results.filter((r) => r.status === 'PASS').length}, skipped: ${results.filter((r) => r.status === 'SKIP').length}.`);
  console.log('-----');
  process.exitCode = failed === 0 ? 0 : 1;
}

main().catch((error) => {
  console.log(`FAIL  verify script  ${scrub(error?.message ?? error)}`);
  process.exitCode = 1;
});
