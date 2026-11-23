import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Like sshWrapper, but also names the throwaway HOME's key as the only identity, so a test never offers a key from the real ~/.ssh
export function sshWrapperWithKey(home) {
  const dir = mkdtempSync(join(tmpdir(), 'legit-sshbin-'));
  const real = execFileSync('/bin/sh', ['-c', 'command -v ssh'], { encoding: 'utf8' }).trim();
  const file = join(dir, 'ssh');
  const ssh = join(home, '.ssh');
  writeFileSync(
    file,
    `#!/bin/sh\nexec '${real}' -F /dev/null -o UserKnownHostsFile='${join(ssh, 'known_hosts')}' -o GlobalKnownHostsFile=/dev/null -o IdentitiesOnly=yes -o IdentityFile='${join(ssh, 'id_ed25519')}' "$@"\n`,
  );
  chmodSync(file, 0o755);
  return dir;
}

// An ssh-add in front of the real one that records its arguments and environment; 'record-only' never calls the real one
export function sshAddShim(mode = 'pass-through') {
  const dir = mkdtempSync(join(tmpdir(), 'legit-sshadd-'));
  const rec = join(dir, 'rec');
  const real = execFileSync('/bin/sh', ['-c', 'command -v ssh-add'], { encoding: 'utf8' }).trim();
  const tail = mode === 'record-only' ? 'exit 0' : `exec '${real}' "$@"`;
  writeFileSync(join(dir, 'ssh-add'), `#!/bin/sh\nprintf '%s\\n' "$@" >> '${rec}.args'\nenv >> '${rec}.env'\n${tail}\n`);
  chmodSync(join(dir, 'ssh-add'), 0o755);
  return { dir, args: `${rec}.args`, env: `${rec}.env` };
}
