import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { PROJECT_DIR } from '../server/config.js';
import { explainGitError, parseGitVersion, repoChecks, summarize, systemChecks } from '../server/doctor.js';
import { explainRemote } from '../scripts/doctor.js';
import { makeRepo, makeRoot, sh, startServer, write } from './helpers.js';

const byId = (results) => Object.fromEntries(results.map((r) => [r.id, r]));

describe('pure helpers', () => {
  it('parses git versions', () => {
    expect(parseGitVersion('git version 2.50.1 (Apple Git-155)')).toEqual([2, 50, 1]);
    expect(parseGitVersion('git version 2.43.0.windows.1')).toEqual([2, 43, 0]);
    expect(parseGitVersion('nope')).toBeNull();
  });

  it('explains dubious ownership with the safe.directory fix', () => {
    const result = explainGitError("fatal: detected dubious ownership in repository at '/x'");
    expect(result.fix).toContain('safe.directory');
  });

  it('explains common remote failures', () => {
    expect(explainRemote("fatal: could not read Username for 'https://x': terminal prompts disabled")).toMatch(/Authentication/);
    expect(explainRemote('Host key verification failed.')).toMatch(/ssh -T/);
    expect(explainRemote('git@x: Permission denied (publickey).')).toMatch(/SSH key/);
    expect(explainRemote('ssh: Could not resolve hostname x')).toMatch(/Host not found/);
  });

  it('summarizes to the worst status', () => {
    expect(summarize([{ status: 'ok' }, { status: 'warn' }])).toBe('warn');
    expect(summarize([{ status: 'warn' }, { status: 'fail' }])).toBe('fail');
    expect(summarize([{ status: 'ok' }])).toBe('ok');
  });
});

describe('systemChecks', () => {
  const saved = { ...process.env };
  afterEach(() => {
    process.env = { ...saved };
  });

  it('passes on a healthy machine and a writable workspace', async () => {
    const results = byId(await systemChecks({ root: makeRoot() }));
    expect(results.node.status).toBe('ok');
    expect(results.git.status).toBe('ok');
    expect(results.workspace.status).toBe('ok');
  });

  it('fails when the commit identity is missing', async () => {
    process.env.GIT_CONFIG_GLOBAL = '/dev/null';
    process.env.GIT_CONFIG_SYSTEM = '/dev/null';
    process.env.GIT_CONFIG_NOSYSTEM = '1';
    const results = byId(await systemChecks({ root: makeRoot() }));
    expect(results.identity.status).toBe('fail');
    expect(results.identity.fix).toContain('user.email');
    expect(results['https-credentials'].status).toBe('warn');
  });

  it('fails for a workspace folder that does not exist', async () => {
    const results = byId(await systemChecks({ root: join(makeRoot(), 'missing') }));
    expect(results.workspace.status).toBe('fail');
  });

  // A child process, because Node reports a deprecation only once per process
  it('runs without a chosen workspace and without deprecation warnings', () => {
    const script = "const m = await import('./server/doctor.js'); const r = await m.systemChecks({ root: null }); console.log(r.find((c) => c.id === 'workspace').status);";
    const out = execFileSync(process.execPath, ['--throw-deprecation', '--input-type=module', '-e', script], { cwd: PROJECT_DIR, encoding: 'utf8', stdio: 'pipe' });
    expect(out.trim()).toBe('warn');
  });
});

describe('repoChecks', () => {
  it('is all ok for a healthy repository', async () => {
    const results = await repoChecks(makeRepo());
    expect(results.every((r) => r.status === 'ok')).toBe(true);
  });

  it('flags a stale index.lock', async () => {
    const repo = makeRepo();
    writeFileSync(join(repo, '.git', 'index.lock'), '');
    expect(byId(await repoChecks(repo))['index-lock'].status).toBe('fail');
  });

  it('flags a merge in progress, conflicts and a detached HEAD', async () => {
    const repo = makeRepo();
    sh(repo, 'switch', '-q', '-c', 'other');
    write(repo, 'a.txt', 'other\n');
    sh(repo, '-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-qam', 'other');
    sh(repo, 'switch', '-q', 'main');
    write(repo, 'a.txt', 'main\n');
    sh(repo, '-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-qam', 'main');
    try {
      sh(repo, 'merge', '-q', 'other');
    } catch {
      // the conflict is the point of this test
    }
    let results = byId(await repoChecks(repo));
    expect(results.operation.status).toBe('warn');
    expect(results.operation.detail).toMatch(/merge/i);
    expect(results.conflicts.status).toBe('warn');

    sh(repo, 'merge', '--abort');
    sh(repo, 'switch', '-q', '--detach', 'HEAD');
    results = byId(await repoChecks(repo));
    expect(results.head.status).toBe('warn');
  });

  it('runs fsck only on a deep check', async () => {
    const repo = makeRepo();
    expect(byId(await repoChecks(repo)).fsck).toBeUndefined();
    expect(byId(await repoChecks(repo, { deep: true })).fsck.status).toBe('ok');
  });
});

describe('doctor over http', () => {
  let server;
  afterEach(() => server?.close());

  it('returns system checks, and repo checks when a repo is given', async () => {
    const repo = makeRepo();
    server = await startServer(repo);
    const systemOnly = await (await server.get('/api/doctor')).json();
    expect(systemOnly.repo).toBeNull();
    expect(systemOnly.system.length).toBeGreaterThan(3);

    const withRepo = await (await server.get('/api/doctor?repo=demo')).json();
    expect(withRepo.repo.find((r) => r.id === 'repo').status).toBe('ok');
    expect((await server.get('/api/doctor?repo=../x')).status).toBe(400);
  });
});
