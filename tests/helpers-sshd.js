import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';

export const SSHD = ['/usr/sbin/sshd', '/usr/local/sbin/sshd', '/opt/homebrew/sbin/sshd'].find((path) => existsSync(path)) ?? null;
export const PASSPHRASE = 'test-passphrase-1234';

async function freePort() {
  const probe = net.createServer();
  await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

const keygen = (...args) => execFileSync('ssh-keygen', ['-q', ...args], { stdio: 'ignore' });

// A real sshd on 127.0.0.1 run as the current user with its own host key, one authorized key and a bare repository
export async function startSshd({ passphrase = PASSPHRASE } = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'legit-sshd-')));
  const hostKey = join(dir, 'host');
  const userKey = join(dir, 'user');
  keygen('-t', 'ed25519', '-N', '', '-f', hostKey);
  keygen('-t', 'ed25519', '-N', passphrase, '-C', 'test-user', '-f', userKey);
  writeFileSync(join(dir, 'authorized_keys'), readFileSync(`${userKey}.pub`));
  chmodSync(join(dir, 'authorized_keys'), 0o600);
  const repo = join(dir, 'repo.git');
  mkdirSync(repo);
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', repo]);

  const port = await freePort();
  const lines = [`Port ${port}`, 'ListenAddress 127.0.0.1', `HostKey ${hostKey}`, `AuthorizedKeysFile ${join(dir, 'authorized_keys')}`, `PidFile ${join(dir, 'sshd.pid')}`, 'UsePAM no', 'PasswordAuthentication no', 'StrictModes no', 'LogLevel ERROR'];
  const configFile = join(dir, 'sshd_config');
  // OpenSSH 9.8+ throttles a source that connects and leaves without logging in, which a key scan does; older sshd does not know the option
  writeFileSync(configFile, [...lines, 'PerSourcePenalties no', ''].join('\n'));
  try {
    execFileSync(SSHD, ['-t', '-f', configFile], { stdio: 'ignore' });
  } catch {
    writeFileSync(configFile, [...lines, ''].join('\n'));
  }
  const child = spawn(SSHD, ['-D', '-f', configFile, '-E', join(dir, 'sshd.log')], { stdio: 'ignore' });
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const up = await new Promise((resolve) => {
      const socket = net.connect(port, '127.0.0.1', () => (socket.destroy(), resolve(true)));
      socket.on('error', () => resolve(false));
    });
    if (up) break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return {
    dir,
    port,
    hostKey,
    userKey,
    passphrase,
    cloneUrl: `ssh://${userInfo().username}@127.0.0.1:${port}${repo}`,
    stop: () => child.kill('SIGTERM'),
  };
}

// An ssh in front of the real one that reads and writes the throwaway HOME, so a test never touches the real ~/.ssh
export function sshWrapper(home) {
  const dir = mkdtempSync(join(tmpdir(), 'legit-sshbin-'));
  const real = execFileSync('/bin/sh', ['-c', 'command -v ssh'], { encoding: 'utf8' }).trim();
  const file = join(dir, 'ssh');
  writeFileSync(file, `#!/bin/sh\nexec '${real}' -F /dev/null -o UserKnownHostsFile='${join(home, '.ssh', 'known_hosts')}' -o GlobalKnownHostsFile=/dev/null -o IdentityFile='${join(home, '.ssh', 'id_ed25519')}' -o IdentitiesOnly=yes "$@"\n`);
  chmodSync(file, 0o755);
  return dir;
}

export function makeHome() {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'legit-ssh-home-')));
  return home;
}
