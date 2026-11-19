import { execFile } from 'node:child_process';
import { accessSync, constants, existsSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { git } from './git.js';

export const MIN_NODE = 22;
export const MIN_GIT = [2, 32];

const check = (id, title, status, detail, fix = null) => ({ id, title, status, detail, fix });

function run(cmd, args) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: 10_000, windowsHide: true, encoding: 'utf8' }, (err, stdout, stderr) => {
      resolve({ code: err ? (typeof err.code === 'number' ? err.code : -1) : 0, stdout, stderr, missing: err?.code === 'ENOENT' });
    });
  });
}

export function parseGitVersion(text) {
  const match = /git version (\d+)\.(\d+)(?:\.(\d+))?/.exec(text);
  return match ? [Number(match[1]), Number(match[2]), Number(match[3] ?? 0)] : null;
}

export function explainGitError(stderr) {
  if (/dubious ownership/.test(stderr)) {
    return {
      detail: 'Git refuses to work in this folder because it is owned by another user.',
      fix: 'If you trust this folder, run: git config --global --add safe.directory <path>',
    };
  }
  if (/not a git repository/i.test(stderr)) {
    return { detail: 'This folder is not a git repository.', fix: 'Clone the repository again or pick another folder.' };
  }
  return { detail: stderr.trim().split('\n')[0]?.slice(0, 200) || 'git failed', fix: null };
}

export async function systemChecks({ root, platform = process.platform } = {}) {
  const results = [];
  const nodeMajor = Number(process.versions.node.split('.')[0]);
  results.push(
    nodeMajor >= MIN_NODE
      ? check('node', 'Node.js', 'ok', `v${process.versions.node}`)
      : check('node', 'Node.js', 'fail', `v${process.versions.node} is older than ${MIN_NODE}`, `Install Node.js ${MIN_NODE} or newer.`),
  );

  const gitVersion = await run('git', ['--version']);
  const version = parseGitVersion(gitVersion.stdout);
  if (gitVersion.missing || !version) {
    results.push(check('git', 'Git', 'fail', 'git was not found on PATH', installHint('git', platform)));
    return results;
  }
  const [major, minor] = version;
  const tooOld = major < MIN_GIT[0] || (major === MIN_GIT[0] && minor < MIN_GIT[1]);
  results.push(
    tooOld
      ? check('git', 'Git', 'fail', `${version.join('.')} is older than ${MIN_GIT.join('.')}`, installHint('git', platform))
      : check('git', 'Git', 'ok', version.join('.')),
  );

  const cwd = root !== undefined && existsSync(root) ? root : homedir();
  const name = (await git(cwd, ['config', 'user.name'], { raw: true })).stdout.trim();
  const email = (await git(cwd, ['config', 'user.email'], { raw: true })).stdout.trim();
  results.push(
    name && email
      ? check('identity', 'Commit identity', 'ok', `${name} <${email}>`)
      : check(
          'identity',
          'Commit identity',
          'fail',
          `Missing ${[!name && 'user.name', !email && 'user.email'].filter(Boolean).join(' and ')}. Commits will fail.`,
          'git config --global user.name "Your Name" && git config --global user.email you@example.com',
        ),
  );

  if (root !== undefined) {
    let rootStatus;
    try {
      if (!statSync(root).isDirectory()) throw new Error('not a directory');
      accessSync(root, constants.W_OK);
      rootStatus = check('workspace', 'Workspace folder', 'ok', root);
    } catch {
      rootStatus = check('workspace', 'Workspace folder', 'fail', `${root} is missing or not writable`, 'Create it or set LAZYGIT_UI_ROOT in .env to another folder.');
    }
    results.push(rootStatus);
  }

  const helpers = (await git(cwd, ['config', '--get-all', 'credential.helper'], { raw: true })).stdout.trim();
  results.push(
    helpers
      ? check('https-credentials', 'HTTPS credentials', 'ok', `credential.helper = ${helpers.split('\n').join(', ')}`)
      : check(
          'https-credentials',
          'HTTPS credentials',
          'warn',
          'No credential helper. Cloning or pushing private repositories over HTTPS will fail.',
          credentialHint(platform),
        ),
  );

  const ssh = await run('ssh', ['-V']);
  if (ssh.missing) {
    results.push(check('ssh', 'SSH', 'warn', 'ssh was not found. SSH clone URLs will fail.', 'Install an OpenSSH client.'));
  } else {
    const agent = process.env.SSH_AUTH_SOCK ? await run('ssh-add', ['-l']) : { code: 2 };
    const sshDir = join(homedir(), '.ssh');
    const keys = existsSync(sshDir) ? readdirSync(sshDir).filter((f) => /^id_[a-z0-9_]+$/.test(f)) : [];
    if (agent.code === 0) results.push(check('ssh', 'SSH', 'ok', 'ssh-agent has keys loaded'));
    else if (keys.length > 0) results.push(check('ssh', 'SSH', 'ok', `Keys found: ${keys.join(', ')}`));
    else if (agent.code === 1) {
      results.push(
        check('ssh', 'SSH', 'warn', 'ssh-agent is reachable but has no keys loaded. SSH clone URLs will fail.', 'On your computer run: ssh-add (or ssh-add --apple-use-keychain on macOS)'),
      );
    } else {
      results.push(
        check('ssh', 'SSH', 'warn', 'No SSH key or agent found. SSH clone URLs will fail.', 'ssh-keygen -t ed25519, then add the public key to your git server.'),
      );
    }
  }
  return results;
}

export async function repoChecks(repo, { deep = false } = {}) {
  const results = [];
  const top = await git(repo, ['rev-parse', '--show-toplevel'], { raw: true });
  if (top.code !== 0) {
    const { detail, fix } = explainGitError(top.stderr);
    results.push(check('repo', 'Repository', 'fail', detail, fix));
    return results;
  }
  results.push(check('repo', 'Repository', 'ok', top.stdout.trim()));

  const exists = async (name) => {
    const out = (await git(repo, ['rev-parse', '--git-path', name], { raw: true })).stdout.trim();
    return out !== '' && existsSync(resolve(repo, out));
  };

  results.push(
    (await exists('index.lock'))
      ? check(
          'index-lock',
          'Index lock',
          'fail',
          'index.lock exists. Git commands that change the index will fail.',
          'Close other git tools. If none is running, delete .git/index.lock.',
        )
      : check('index-lock', 'Index lock', 'ok', 'No stale lock'),
  );

  const operations = [
    ['MERGE_HEAD', 'A merge', 'git merge --continue or git merge --abort'],
    ['rebase-merge', 'A rebase', 'git rebase --continue or git rebase --abort'],
    ['rebase-apply', 'A rebase or am', 'git rebase --continue / --abort (or git am --abort)'],
    ['CHERRY_PICK_HEAD', 'A cherry-pick', 'git cherry-pick --continue or --abort'],
    ['REVERT_HEAD', 'A revert', 'git revert --continue or --abort'],
    ['BISECT_LOG', 'A bisect', 'git bisect reset'],
  ];
  const pending = [];
  for (const [file, label, fix] of operations) if (await exists(file)) pending.push({ label, fix });
  results.push(
    pending.length > 0
      ? check('operation', 'Operation in progress', 'warn', `${pending.map((p) => p.label).join(', ')} is in progress.`, pending.map((p) => p.fix).join('; '))
      : check('operation', 'Operation in progress', 'ok', 'None'),
  );

  const head = await git(repo, ['symbolic-ref', '-q', 'HEAD'], { raw: true });
  results.push(
    head.code === 0
      ? check('head', 'HEAD', 'ok', head.stdout.trim().replace('refs/heads/', ''))
      : check('head', 'HEAD', 'warn', 'Detached HEAD. New commits will not belong to a branch.', 'Check out a branch, or create one with n in Branches.'),
  );

  const conflicts = (await git(repo, ['diff', '--name-only', '--diff-filter=U'], { raw: true })).stdout.trim();
  results.push(
    conflicts
      ? check('conflicts', 'Conflicts', 'warn', `${conflicts.split('\n').length} file(s) have unresolved conflicts.`, 'Resolve them, then stage the files.')
      : check('conflicts', 'Conflicts', 'ok', 'None'),
  );

  if (deep) {
    const fsck = await git(repo, ['fsck', '--no-progress', '--connectivity-only'], { raw: true, timeout: 10 * 60_000 });
    results.push(
      fsck.code === 0
        ? check('fsck', 'Object database', 'ok', 'git fsck found no problems')
        : check('fsck', 'Object database', 'fail', (fsck.stderr || fsck.stdout).trim().split('\n')[0]?.slice(0, 200), 'Back up your work, then re-clone the repository.'),
    );
  }
  return results;
}

function installHint(tool, platform) {
  if (platform === 'darwin') return `brew install ${tool}`;
  if (platform === 'win32') return tool === 'git' ? 'winget install --id Git.Git -e' : 'winget install --id OpenJS.NodeJS.LTS -e';
  return `Install ${tool} with your distribution's package manager.`;
}

function credentialHint(platform) {
  if (platform === 'darwin') return 'git config --global credential.helper osxkeychain';
  if (platform === 'win32') return 'Git for Windows includes Git Credential Manager; reinstall Git with it enabled.';
  return 'Install Git Credential Manager or use git config --global credential.helper libsecret.';
}

export function summarize(results) {
  return results.some((r) => r.status === 'fail') ? 'fail' : results.some((r) => r.status === 'warn') ? 'warn' : 'ok';
}
