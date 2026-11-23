import { execFile } from 'node:child_process';
import { statSync, existsSync } from 'node:fs';
import { dirname } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createAskpass, gitPolicy } from '../server/askpass.js';

const TOKEN = 'glpat-SECRET-TOKEN-1234567890';
const AUTHORITY = 'git.example.com';

const hosted = {
  credential: (id) => (id === 'gitlab:git.example.com' ? { kind: 'gitlab', token: TOKEN } : null),
};

// What git does: run the program with the question as its only argument
function ask(grant, prompt, env = {}) {
  return new Promise((resolve) => {
    execFile(grant.program, [prompt], { env: { ...process.env, ...grant.env, ...env }, encoding: 'utf8', timeout: 10_000 }, (error, stdout) => {
      resolve({ code: error ? (error.code ?? 1) : 0, out: stdout });
    });
  });
}

describe.skipIf(process.platform === 'win32')('askpass broker', () => {
  let askpass;
  let logs;
  const make = (options) => {
    logs = [];
    askpass?.close();
    askpass = createAskpass({ log: (entry) => logs.push(entry), ...options });
    return askpass;
  };
  afterEach(() => askpass?.close());

  const gitGrant = (options) => make(options).issue({ purpose: 'clone', answer: gitPolicy({ hosted, authority: AUTHORITY, accountId: 'gitlab:git.example.com' }) });

  it('answers the username and then the password of the account, nothing else', async () => {
    const grant = await gitGrant();
    expect(await ask(grant, "Username for 'https://git.example.com': ")).toEqual({ code: 0, out: 'oauth2\n' });
    expect(await ask(grant, "Password for 'https://oauth2@git.example.com': ")).toEqual({ code: 0, out: `${TOKEN}\n` });
  });

  it('never puts the token in what the process is given, nor in the log', async () => {
    const grant = await gitGrant();
    await ask(grant, "Password for 'https://oauth2@git.example.com': ");
    await ask(grant, "Password for 'https://evil.example.com': ");
    expect(JSON.stringify(grant.env)).not.toContain('SECRET');
    expect(grant.program).not.toContain('SECRET');
    expect(JSON.stringify(logs)).not.toContain('SECRET');
    expect(JSON.stringify(logs)).not.toContain(grant.env.LEGIT_ASKPASS_NONCE);
  });

  it.each([
    ["another host", "Password for 'https://evil.example.com': "],
    ["another port", "Password for 'https://git.example.com:8443': "],
    ["a host that only starts like it", "Password for 'https://git.example.com.evil.example': "],
    ["a login in the host part", "Password for 'https://git.example.com@evil.example': "],
    ["plain http", "Password for 'http://git.example.com': "],
    ["another question", "Enter passphrase for key '/home/x/.ssh/id_ed25519': "],
    ["no question", ''],
    ["an oversize question", `Password for 'https://${'a'.repeat(600)}': `],
  ])('refuses %s', async (_name, prompt) => {
    const grant = await gitGrant();
    const result = await ask(grant, prompt);
    expect(result.code).not.toBe(0);
    expect(result.out).toBe('');
    expect(logs.some((entry) => entry.event === 'askpass_refused')).toBe(true);
  });

  it('refuses a third answer of the same kind', async () => {
    const grant = await gitGrant();
    const prompt = "Password for 'https://oauth2@git.example.com': ";
    expect((await ask(grant, prompt)).code).toBe(0);
    expect((await ask(grant, prompt)).code).toBe(0);
    expect((await ask(grant, prompt)).code).not.toBe(0);
    expect(logs.at(-1)).toMatchObject({ event: 'askpass_refused', reason: 'limit' });
  });

  it('refuses a wrong, missing, revoked or expired nonce', async () => {
    const grant = await gitGrant();
    const prompt = "Password for 'https://oauth2@git.example.com': ";
    expect((await ask(grant, prompt, { LEGIT_ASKPASS_NONCE: '0'.repeat(32) })).code).not.toBe(0);
    expect((await ask(grant, prompt, { LEGIT_ASKPASS_NONCE: '' })).code).not.toBe(0);
    expect((await ask(grant, prompt, { LEGIT_ASKPASS_SOCK: '/nonexistent/socket' })).code).not.toBe(0);
    grant.revoke();
    expect((await ask(grant, prompt)).code).not.toBe(0);

    const short = await gitGrant({ ttlMs: 1 });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect((await ask(short, prompt)).code).not.toBe(0);
    expect(logs.some((entry) => entry.reason === 'expired')).toBe(true);
  });

  it('refuses when the account has been disconnected meanwhile', async () => {
    const gone = { credential: () => null };
    const grant = await make().issue({ purpose: 'clone', answer: gitPolicy({ hosted: gone, authority: AUTHORITY, accountId: 'gitlab:git.example.com' }) });
    expect((await ask(grant, "Password for 'https://oauth2@git.example.com': ")).code).not.toBe(0);
  });

  describe('several hosts in one grant', () => {
    const accounts = { a: { kind: 'gitlab', token: 'glpat-A-SECRET-1234567890' }, b: { kind: 'github', token: 'ghp_B_SECRET_1234567890' } };
    const many = { credential: (id) => accounts[id] ?? null };
    const targets = [
      { authority: 'a.example.com', accountId: 'a' },
      { authority: 'b.example.com:8443', accountId: 'b' },
    ];
    const grantFor = () => make().issue({ purpose: 'sync', answer: gitPolicy({ hosted: many, targets }) });

    it('answers each host with its own account and nothing for a host that is not listed', async () => {
      const grant = await grantFor();
      expect(await ask(grant, "Username for 'https://a.example.com': ")).toEqual({ code: 0, out: 'oauth2\n' });
      expect(await ask(grant, "Password for 'https://oauth2@a.example.com': ")).toEqual({ code: 0, out: `${accounts.a.token}\n` });
      expect(await ask(grant, "Username for 'https://b.example.com:8443': ")).toEqual({ code: 0, out: 'x-access-token\n' });
      expect(await ask(grant, "Password for 'https://x-access-token@b.example.com:8443': ")).toEqual({ code: 0, out: `${accounts.b.token}\n` });
      for (const prompt of ["Password for 'https://c.example.com': ", "Password for 'https://b.example.com': ", "Password for 'https://A.EXAMPLE.COM.evil.example': "]) {
        const refused = await ask(grant, prompt);
        expect(refused).toEqual({ code: expect.any(Number), out: '' });
        expect(refused.code).not.toBe(0);
      }
      expect(JSON.stringify(logs)).not.toContain('SECRET');
    });

    it('counts the two answers of a kind per host, so one host cannot use up the other', async () => {
      const grant = await grantFor();
      const prompt = (host) => `Password for 'https://u@${host}': `;
      expect((await ask(grant, prompt('a.example.com'))).code).toBe(0);
      expect((await ask(grant, prompt('a.example.com'))).code).toBe(0);
      expect((await ask(grant, prompt('a.example.com'))).code).not.toBe(0);
      expect(logs.at(-1)).toMatchObject({ event: 'askpass_refused', reason: 'limit' });
      expect((await ask(grant, prompt('b.example.com:8443'))).code).toBe(0);
    });

    it('still works with the single authority of a clone and ignores case in the host', async () => {
      const grant = await gitGrant();
      expect(await ask(grant, "Password for 'https://oauth2@GIT.EXAMPLE.COM': ")).toEqual({ code: 0, out: `${TOKEN}\n` });
    });
  });

  it('keeps the socket in a folder only the current user can open and removes it on close', async () => {
    const grant = await gitGrant();
    const dir = dirname(grant.program);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    expect(statSync(grant.program).mode & 0o777).toBe(0o700);
    expect(statSync(grant.env.LEGIT_ASKPASS_SOCK).mode & 0o077).toBe(0);
    askpass.close();
    expect(existsSync(dir)).toBe(false);
  });

  it('can carry an answer that is empty on purpose and tells the two kinds of refusal apart', async () => {
    const grant = await make().issue({ purpose: 'test', answer: () => ({ value: '' }) });
    expect(await ask(grant, 'anything')).toEqual({ code: 0, out: '\n' });
    const refusing = await askpass.issue({ purpose: 'test', answer: () => ({ refuse: 'no' }) });
    expect((await ask(refusing, 'anything')).code).not.toBe(0);
  });
});

describe('gitPolicy limits and fallback', () => {
  const credentials = { credential: (id) => (id === 'gitlab:a.example.com' || id === 'gitlab:late.example.com' ? { kind: 'gitlab', token: TOKEN } : null) };
  const password = (host) => `Password for 'https://oauth2@${host}': `;

  it('gives a host as many answers as the git processes that will ask there, and no more', () => {
    const answer = gitPolicy({ hosted: credentials, targets: [{ authority: 'a.example.com', accountId: 'gitlab:a.example.com', limit: 6 }] });
    for (let n = 0; n < 6; n += 1) expect(answer(password('a.example.com'))).toEqual({ value: TOKEN });
    expect(answer(password('a.example.com'))).toEqual({ refuse: 'limit' });
    expect(answer("Username for 'https://a.example.com': ")).toEqual({ value: 'oauth2' });
  });

  it('keeps two answers of each kind when no limit is given', () => {
    const answer = gitPolicy({ hosted: credentials, targets: [{ authority: 'a.example.com', accountId: 'gitlab:a.example.com' }] });
    expect(answer(password('a.example.com')).value).toBe(TOKEN);
    expect(answer(password('a.example.com')).value).toBe(TOKEN);
    expect(answer(password('a.example.com'))).toEqual({ refuse: 'limit' });
  });

  it('signs in to a host found only while the job runs when a connected account belongs to it, and to no other', () => {
    const fallback = (host) => (host === 'late.example.com' ? 'gitlab:late.example.com' : null);
    const answer = gitPolicy({ hosted: credentials, targets: [{ authority: 'a.example.com', accountId: 'gitlab:a.example.com' }], fallback, fallbackLimit: 4 });
    for (let n = 0; n < 4; n += 1) expect(answer(password('late.example.com')).value).toBe(TOKEN);
    expect(answer(password('late.example.com'))).toEqual({ refuse: 'limit' });
    expect(answer(password('stranger.example.com'))).toMatchObject({ refuse: 'host' });
    expect(answer(password('late.example.com.evil.example'))).toMatchObject({ refuse: 'host' });
  });

  it('refuses a host nobody listed when there is no fallback', () => {
    const answer = gitPolicy({ hosted: credentials, targets: [{ authority: 'a.example.com', accountId: 'gitlab:a.example.com' }] });
    expect(answer(password('late.example.com'))).toMatchObject({ refuse: 'host' });
  });
});
