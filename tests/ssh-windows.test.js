import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { baseEnv } from '../server/ssh-run.js';
import { sshKeysRoutes } from '../server/ssh-keys.js';

describe('what an OpenSSH tool is started with', () => {
  const env = { PATH: '/bin', SystemRoot: 'C:\\Windows', USERPROFILE: 'C:\\Users\\a', TEMP: 'C:\\T', SECRET_TOKEN: 'nope', HOME: '/home/a' };

  it('is the path and the C locale on unix, nothing else', () => {
    expect(baseEnv({ platform: 'darwin', env })).toEqual({ PATH: '/bin', LC_ALL: 'C' });
    expect(baseEnv({ platform: 'linux', env })).toEqual({ PATH: '/bin', LC_ALL: 'C' });
  });

  it('adds only the variables Windows needs, and only those that are set', () => {
    expect(baseEnv({ platform: 'win32', env })).toEqual({ PATH: '/bin', LC_ALL: 'C', SystemRoot: 'C:\\Windows', USERPROFILE: 'C:\\Users\\a', TEMP: 'C:\\T' });
    expect(baseEnv({ platform: 'win32', env: { PATH: 'x' } })).toEqual({ PATH: 'x', LC_ALL: 'C' });
  });
});

describe.skipIf(process.platform === 'win32')('finding the ssh-agent', () => {
  let home;
  let bin;
  let savedPath;
  let savedSock;

  beforeEach(() => {
    home = realpathSync(mkdtempSync(join(tmpdir(), 'legit-ssh-win-')));
    bin = join(home, 'bin');
    mkdirSync(bin);
    mkdirSync(join(home, '.ssh'), { mode: 0o700 });
    execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', 'win-test', '-f', join(home, '.ssh', 'id_ed25519_win')], { stdio: 'ignore' });
    savedPath = process.env.PATH;
    savedSock = process.env.SSH_AUTH_SOCK;
    delete process.env.SSH_AUTH_SOCK;
    process.env.PATH = `${bin}${delimiter}${process.env.PATH}`;
  });

  afterEach(() => {
    process.env.PATH = savedPath;
    if (savedSock === undefined) delete process.env.SSH_AUTH_SOCK;
    else process.env.SSH_AUTH_SOCK = savedSock;
    rmSync(home, { recursive: true, force: true });
  });

  // An ssh-add that answers -l with the given exit status and records the variables it was started with
  function shim(code) {
    const file = join(bin, 'ssh-add');
    writeFileSync(file, `#!/bin/sh\necho "HOME=$HOME USERPROFILE=$USERPROFILE SOCK=$SSH_AUTH_SOCK" > '${join(home, 'seen')}'\nif [ "$1" = "-l" ]; then echo "256 SHA256:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA other (ED25519)"; exit ${code}; fi\nexit 1\n`);
    chmodSync(file, 0o755);
  }

  const routes = (platform) => sshKeysRoutes({ home, canOpen: true, platform });
  const listed = async (platform) => routes(platform)['GET /api/ssh/keys']({});

  it.each([[0], [1]])('on Windows the agent is reachable without SSH_AUTH_SOCK when ssh-add -l exits %i', async (code) => {
    shim(code);
    const body = await listed('win32');
    expect(body.agent).toBe('available');
    expect(body.keychainSupported).toBe(false);
    expect(body.keys.map((key) => key.name)).toEqual(['id_ed25519_win']);
    expect(readFileSync(join(home, 'seen'), 'utf8')).toBe(`HOME=${home} USERPROFILE=${home} SOCK=\n`);
  });

  it('on Windows the agent is unavailable when ssh-add -l exits 2', async () => {
    shim(2);
    expect((await listed('win32')).agent).toBe('unavailable');
  });

  it('on Windows adding a key says to start the OpenSSH Authentication Agent service when there is none', async () => {
    shim(2);
    await expect(routes('win32')['POST /api/ssh/agent']({ body: { name: 'id_ed25519_win' } })).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/OpenSSH Authentication Agent/) });
  });

  it('on macOS and Linux an agent still needs SSH_AUTH_SOCK, whatever ssh-add says', async () => {
    shim(0);
    for (const platform of ['darwin', 'linux']) expect((await listed(platform)).agent).toBe('unavailable');
    await expect(routes('darwin')['POST /api/ssh/agent']({ body: { name: 'id_ed25519_win' } })).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/No ssh-agent is running/) });
  });

  it('on macOS the socket is handed on and USERPROFILE is not', async () => {
    shim(0);
    process.env.SSH_AUTH_SOCK = '/tmp/agent.sock';
    expect((await listed('darwin')).agent).toBe('available');
    expect(readFileSync(join(home, 'seen'), 'utf8')).toBe(`HOME=${home} USERPROFILE= SOCK=/tmp/agent.sock\n`);
  });
});
