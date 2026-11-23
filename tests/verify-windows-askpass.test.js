import { execFile, execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const SCRIPT = new URL('../scripts/verify-windows-askpass.js', import.meta.url).pathname;
const have = (command, args) => {
  try {
    execFileSync(command, args, { stdio: 'ignore' });
    return true;
  } catch (error) {
    return error.code !== 'ENOENT';
  }
};
// The script needs git and the OpenSSH tools; without them there is nothing to run it against
const TOOLS = have('git', ['--version']) && have('ssh-agent', ['-k']) && have('ssh-keygen', ['-?']) && have('ssh-add', ['-?']);

function runScript(env) {
  return new Promise((resolve) => {
    execFile(process.execPath, [SCRIPT], { env, encoding: 'utf8', timeout: 90_000 }, (error, stdout, stderr) => {
      resolve({ code: error ? (error.code ?? 1) : 0, out: stdout, err: stderr });
    });
  });
}

describe.skipIf(!TOOLS)('scripts/verify-windows-askpass.js (needs git, ssh-agent, ssh-keygen and ssh-add on the PATH)', () => {
  const cleanup = [];
  afterEach(() => {
    for (const fn of cleanup.splice(0)) fn();
  });

  const makeHome = () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), 'legit-verify-home-')));
    cleanup.push(() => rmSync(home, { recursive: true, force: true }));
    return home;
  };
  const stepLines = (out) => out.split('----- summary')[0].split('\n').filter((line) => /^(PASS|FAIL|SKIP)  /.test(line));
  const noSecrets = (text) => {
    expect(text).not.toMatch(/verify-[0-9a-f]{24}/);
    expect(text).not.toMatch(/pp-[0-9a-f]{24}/);
  };

  it('passes every step against a temporary agent, prints one line per step and never prints a secret', async () => {
    const home = makeHome();
    const sock = join(home, 'agent.sock');
    const started = execFileSync('ssh-agent', ['-a', sock, '-s'], { encoding: 'utf8', env: { PATH: process.env.PATH } });
    const pid = Number(/SSH_AGENT_PID=(\d+)/.exec(started)?.[1]);
    cleanup.push(() => process.kill(pid));

    const result = await runScript({ PATH: process.env.PATH, HOME: home, USERPROFILE: home, SSH_AUTH_SOCK: sock });
    expect(result.code).toBe(0);
    const lines = stepLines(result.out);
    expect(lines.map((line) => line.split('  ')[1].slice(0, 1))).toEqual(['1', '2', '3', '4', '5']);
    expect(lines.map((line) => line.split('  ')[0])).toEqual(['PASS', 'PASS', 'PASS', 'PASS', 'PASS']);
    expect(result.out).toMatch(/----- summary \(safe to paste into a bug report\) -----/);
    expect(result.out).toMatch(/No step failed\. Passed: 5, skipped: 0\./);
    noSecrets(result.out + result.err);
    expect(readdirSync(home).filter((name) => name !== 'agent.sock')).toEqual([]);
  });

  it('skips the ssh-add step without an agent and still exits 0', async () => {
    const home = makeHome();
    const result = await runScript({ PATH: process.env.PATH, HOME: home, USERPROFILE: home, SSH_AUTH_SOCK: join(home, 'nobody-listens.sock') });
    expect(result.code).toBe(0);
    const lines = stepLines(result.out);
    expect(lines).toHaveLength(5);
    expect(lines[3]).toMatch(/^SKIP  4 ssh-add calls the helper  no ssh-agent is running/);
    expect(lines.filter((line) => line.startsWith('FAIL'))).toEqual([]);
    expect(result.out).toMatch(/INFO  ssh-agent is not running/);
    noSecrets(result.out + result.err);
  });

  it('removes its temporary folders when it is done', async () => {
    const home = makeHome();
    const before = readdirSync(tmpdir()).filter((name) => (name.startsWith('legit-verify-') && !name.startsWith('legit-verify-home-')) || name.startsWith('legit-ap-')).length;
    await runScript({ PATH: process.env.PATH, HOME: home, USERPROFILE: home, SSH_AUTH_SOCK: join(home, 'nobody-listens.sock') });
    const after = readdirSync(tmpdir()).filter((name) => (name.startsWith('legit-verify-') && !name.startsWith('legit-verify-home-')) || name.startsWith('legit-ap-')).length;
    expect(after).toBeLessThanOrEqual(before);
  });
});
