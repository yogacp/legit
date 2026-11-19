import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import net from 'node:net';
import { join } from 'node:path';
import { parseCloneUrl } from '../server/clone.js';
import { loadEnv, PROJECT_DIR, readConfig } from '../server/config.js';
import { repoChecks, summarize, systemChecks } from '../server/doctor.js';
import { gitEnv } from '../server/git.js';
import { createWorkspace } from '../server/workspace.js';

const color = process.stdout.isTTY && !process.env.NO_COLOR;
const paint = (code, text) => (color ? `\x1b[${code}m${text}\x1b[0m` : text);
const LABEL = { ok: paint(32, ' OK '), warn: paint(33, 'WARN'), fail: paint(31, 'FAIL') };

function print(title, results) {
  console.log(`\n${paint(1, title)}`);
  for (const r of results) {
    console.log(`  [${LABEL[r.status]}] ${r.title}: ${r.detail}`);
    if (r.fix && r.status !== 'ok') console.log(`         fix: ${r.fix}`);
  }
}

function argValue(args, name) {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
}

function portFree(port, host) {
  return new Promise((resolve) => {
    const probe = net.createServer();
    probe.once('error', () => resolve(false));
    probe.listen(port, host, () => probe.close(() => resolve(true)));
  });
}

function lsRemote(url, protocols) {
  return new Promise((resolve) => {
    execFile(
      'git',
      ['ls-remote', '--heads', '--', url],
      {
        env: gitEnv({ GIT_ALLOW_PROTOCOL: protocols.join(':'), GIT_SSH_COMMAND: 'ssh -o BatchMode=yes -o ConnectTimeout=15' }),
        timeout: 30_000,
        windowsHide: true,
        encoding: 'utf8',
      },
      (err, stdout, stderr) => resolve({ ok: !err, stderr: stderr ?? '' }),
    );
  });
}

export function explainRemote(stderr) {
  if (/Authentication failed|could not read Username|terminal prompts disabled|401|403/i.test(stderr)) {
    return 'Authentication needed. Sign in once with git in a terminal so the credential manager stores it.';
  }
  if (/Host key verification failed/i.test(stderr)) return 'Unknown SSH host. Run "ssh -T <user>@<host>" once and accept the host key.';
  if (/Permission denied \(publickey/i.test(stderr)) return 'The server rejected your SSH key. Add your public key to the git server.';
  if (/Could not resolve host|Name or service not known/i.test(stderr)) return 'Host not found. Check the URL and your network or VPN.';
  if (/Connection (timed out|refused)|Operation timed out/i.test(stderr)) return 'Could not connect. The port may be blocked; try the HTTPS URL.';
  if (/not found|does not appear to be a git repository/i.test(stderr)) return 'Repository not found, or you have no access to it.';
  return stderr.trim().split('\n').at(-1)?.slice(0, 200) || 'git ls-remote failed';
}

async function main() {
  const args = process.argv.slice(2);
  let config;
  try {
    loadEnv();
    config = readConfig([], process.env);
  } catch (error) {
    print('Configuration', [{ title: 'Settings', status: 'fail', detail: error.message, fix: 'Fix .env, or run npm run setup.' }]);
    process.exitCode = 1;
    return;
  }

  const system = await systemChecks({ root: config.root });
  system.push(
    existsSync(join(PROJECT_DIR, 'dist', 'index.html'))
      ? { title: 'Build', status: 'ok', detail: 'dist/ is present' }
      : { title: 'Build', status: 'warn', detail: 'dist/ is missing', fix: 'npm run build (npm start also builds)' },
  );
  system.push(
    (await portFree(config.port, config.host))
      ? { title: 'Port', status: 'ok', detail: `${config.port} is free` }
      : { title: 'Port', status: 'warn', detail: `${config.port} is in use (lazygit-ui may already be running)`, fix: 'Stop the other process or set PORT in .env.' },
  );
  print('System', system);
  const all = [...system];

  const workspaceOk = system.find((r) => r.id === 'workspace')?.status === 'ok';
  const gitOk = system.find((r) => r.id === 'git')?.status === 'ok';
  if (workspaceOk && gitOk) {
    const workspace = createWorkspace(config.root);
    const only = argValue(args, '--repo');
    const names = only ? [only] : await workspace.list();
    if (names.length === 0) console.log(`\nNo repositories in ${config.root} yet. Clone one from the UI.`);
    for (const name of names) {
      let results;
      try {
        results = await repoChecks(await workspace.resolveRepo(name), { deep: args.includes('--deep') });
      } catch (error) {
        results = [{ title: 'Repository', status: 'fail', detail: error.message, fix: null }];
      }
      print(`Repository ${name}`, results);
      all.push(...results);
    }
  }

  const remote = argValue(args, '--remote');
  if (remote) {
    let result;
    try {
      const source = parseCloneUrl(remote, config.cloneProtocols);
      const res = await lsRemote(source.url, config.cloneProtocols);
      result = res.ok
        ? { title: 'Remote access', status: 'ok', detail: `${source.host} answered over ${source.protocol}` }
        : { title: 'Remote access', status: 'fail', detail: explainRemote(res.stderr) };
    } catch (error) {
      result = { title: 'Remote access', status: 'fail', detail: error.message };
    }
    print('Remote', [result]);
    all.push(result);
  }

  const overall = summarize(all);
  console.log(`\nResult: ${LABEL[overall]}${args.includes('--deep') ? '' : '  (add --deep to also run git fsck)'}`);
  if (overall === 'fail') process.exitCode = 1;
}

if (process.argv[1] && import.meta.filename === process.argv[1]) {
  await main();
}
