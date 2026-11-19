import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildRebasePlan, shellQuote } from '../server/rebase-plan.js';
import { HttpError } from '../server/validate.js';
import { currentSha, messageFor } from '../scripts/rebase-editor.js';
import { makeRepo, makeRoot, sh, startServer, write } from './helpers.js';

const H = (n) => `${String(n).repeat(7)}${'0'.repeat(33)}`;

describe('buildRebasePlan', () => {
  const range = [H(1), H(2), H(3), H(4), H(5)];
  const steps = (actions, extra = {}) => range.map((hash, i) => ({ hash, action: actions[i], ...(extra[i] ?? {}) }));

  it('writes a todo in the given order and keys messages by the commit git edits', () => {
    const plan = buildRebasePlan(range, [
      { hash: H(3), action: 'pick' },
      { hash: H(1), action: 'reword', message: 'New first\n\nbody  \n' },
      { hash: H(2), action: 'squash' },
      { hash: H(4), action: 'drop' },
      { hash: H(5), action: 'fixup' },
    ].map((s, i) => (i === 1 ? { ...s } : s)));
    expect(plan.todo).toBe(`pick ${H(3)}\nreword ${H(1)}\nsquash ${H(2)}\ndrop ${H(4)}\nfixup ${H(5)}\n`);
    expect(plan.messages).toEqual({ [H(1)]: 'New first\n\nbody', [H(5)]: 'New first\n\nbody' });
  });

  it('needs no message for a pick with only fixups', () => {
    const plan = buildRebasePlan(range, steps(['pick', 'fixup', 'fixup', 'pick', 'edit']));
    expect(plan.messages).toEqual({});
  });

  it('keys a squash chain on a pick by its last commit', () => {
    const plan = buildRebasePlan(range, steps(['pick', 'squash', 'fixup', 'pick', 'pick'], { 0: { message: 'Combined' } }));
    expect(plan.messages).toEqual({ [H(3)]: 'Combined' });
  });

  it.each([
    ['a missing commit', range.slice(1).map((hash) => ({ hash, action: 'pick' }))],
    ['a duplicated commit', [...range.slice(0, 4), H(1)].map((hash) => ({ hash, action: 'pick' }))],
    ['an unknown commit', [...range.slice(0, 4), H(9)].map((hash) => ({ hash, action: 'pick' }))],
    ['an exec line', steps(['pick', 'exec', 'pick', 'pick', 'pick'])],
    ['a break line', steps(['pick', 'break', 'pick', 'pick', 'pick'])],
    ['squash first', steps(['squash', 'pick', 'pick', 'pick', 'pick'])],
    ['fixup first after drops', steps(['drop', 'fixup', 'pick', 'pick', 'pick'])],
    ['every commit dropped', steps(['drop', 'drop', 'drop', 'drop', 'drop'])],
    ['a reword without a message', steps(['pick', 'reword', 'pick', 'pick', 'pick'])],
    ['a squash chain without a message', steps(['pick', 'squash', 'pick', 'pick', 'pick'])],
    ['a non-array plan', 'pick everything'],
    ['a null step', [null, ...steps(['pick', 'pick', 'pick', 'pick'])]],
  ])('rejects %s', (_, plan) => {
    expect(() => buildRebasePlan(range, plan)).toThrow(HttpError);
  });

  it('quotes for the shell, including single quotes', () => {
    expect(shellQuote("/Users/o'neil/My App/node")).toBe("'/Users/o'\\''neil/My App/node'");
  });
});

describe('rebase editor script', () => {
  it('reads the current commit from the last done line', () => {
    expect(currentSha('pick 1111111 a\n# comment\nreword 2222222abc b\n\n')).toBe('2222222abc');
    expect(currentSha('')).toBeNull();
  });

  it('matches full and abbreviated SHAs and leaves unknown commits alone', () => {
    const plan = { messages: { [H(2)]: 'Planned' } };
    expect(messageFor(plan, `reword ${H(2).slice(0, 9)}`)).toBe('Planned\n');
    expect(messageFor(plan, `squash ${H(2)}`)).toBe('Planned\n');
    expect(messageFor(plan, `pick ${H(3)}`)).toBeNull();
    expect(messageFor(plan, 'pick 22')).toBeNull();
  });

  it('writes the todo and the planned message when git calls it', () => {
    const dir = mkdtempSync(join(tmpdir(), 'lazygit-ui-editor-'));
    const planPath = join(dir, 'plan.json');
    writeFileSync(join(dir, 'done'), `pick ${H(1)}\nreword ${H(2)}\n`);
    writeFileSync(planPath, JSON.stringify({ todo: 'pick abc\n', messages: { [H(2)]: 'From plan' }, doneFile: join(dir, 'done') }));
    const run = (mode, file) =>
      execFileSync(process.execPath, ['scripts/rebase-editor.js', mode, file], { env: { ...process.env, LAZYGIT_UI_REBASE_PLAN: planPath } });
    writeFileSync(join(dir, 'todo'), 'original');
    run('todo', join(dir, 'todo'));
    expect(readFileSync(join(dir, 'todo'), 'utf8')).toBe('pick abc\n');
    writeFileSync(join(dir, 'msg'), 'git default');
    run('message', join(dir, 'msg'));
    expect(readFileSync(join(dir, 'msg'), 'utf8')).toBe('From plan\n');
  });
});

describe('interactive rebase over http', () => {
  let repo;
  let server;
  const json = async (res) => res.json();
  const log = () => sh(repo, 'log', '--format=%s', '-10').trim().split('\n');
  const body = (ref = 'HEAD') => sh(repo, 'log', '-1', '--format=%B', ref).trim();

  beforeEach(async () => {
    repo = makeRepo();
    for (let i = 1; i <= 5; i += 1) {
      write(repo, `f${i}.txt`, `v${i}\n`);
      sh(repo, 'add', '.');
      sh(repo, 'commit', '-q', '-m', `c${i}`);
    }
    server = await startServer(repo);
  });
  afterEach(() => server.close());

  const base = () => sh(repo, 'rev-parse', 'HEAD~5').trim();
  const range = () => sh(repo, 'rev-list', '--reverse', 'HEAD~5..HEAD').trim().split('\n');
  const start = (steps, extra = {}) => server.post('/api/rebase', { base: base(), steps, confirm: true, ...extra });
  const planExists = () => existsSync(join(repo, '.git', 'lazygit-ui-rebase.json'));

  it('describes the commits after the base, oldest first, with pushed flags', async () => {
    const remote = join(makeRoot(), 'origin.git');
    sh(repo, 'init', '-q', '--bare', remote);
    sh(repo, 'remote', 'add', 'origin', remote);
    sh(repo, 'push', '-q', 'origin', 'HEAD~3:refs/heads/main');
    const plan = await json(await server.get(`/api/rebase/plan?base=${base()}`));
    expect(plan.branch).toBe('main');
    expect(plan.commits.map((c) => c.subject)).toEqual(['c1', 'c2', 'c3', 'c4', 'c5']);
    expect(plan.commits.map((c) => c.pushed)).toEqual([true, true, false, false, false]);
    expect(plan).toMatchObject({ merges: 0, dirty: false, busy: false, count: 5 });
  });

  it('reorders, drops, rewords, squashes and fixes up in one run', async () => {
    const [c1, c2, c3, c4, c5] = range();
    const res = await start([
      { hash: c2, action: 'pick' },
      { hash: c1, action: 'reword', message: 'first, renamed' },
      { hash: c3, action: 'drop' },
      { hash: c4, action: 'pick', message: 'four and five together\n\nsquashed' },
      { hash: c5, action: 'squash' },
    ]);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, stopped: null });
    expect(log().slice(0, 3)).toEqual(['four and five together', 'first, renamed', 'c2']);
    expect(body()).toBe('four and five together\n\nsquashed');
    expect(existsSync(join(repo, 'f3.txt'))).toBe(false);
    expect(existsSync(join(repo, 'f5.txt'))).toBe(true);
    expect(planExists()).toBe(false);
  });

  it('keeps the first message for a fixup and ignores the user sequence.editor', async () => {
    sh(repo, 'config', 'sequence.editor', 'false');
    sh(repo, 'config', 'core.editor', 'false');
    const [c1, c2, c3, c4, c5] = range();
    const res = await start([c1, c2, c3, c4, c5].map((hash, i) => ({ hash, action: i === 4 ? 'fixup' : 'pick' })));
    expect(res.status).toBe(200);
    expect(log()[0]).toBe('c4');
    expect(readFileSync(join(repo, 'f5.txt'), 'utf8')).toBe('v5\n');
  });

  it('stores a reworded message literally, with no shell expansion', async () => {
    const marker = join(tmpdir(), `lazygit-ui-rebase-${Date.now()}`);
    const [c1, ...rest] = range();
    const message = `say "hi" $(touch ${marker}) \`touch ${marker}\` 'q'`;
    await start([{ hash: c1, action: 'reword', message }, ...rest.map((hash) => ({ hash, action: 'pick' }))]);
    expect(body('HEAD~4')).toBe(message);
    expect(existsSync(marker)).toBe(false);
  });

  it('stops at an edit, amends staged changes and continues', async () => {
    const commits = range();
    const steps = commits.map((hash, i) => ({ hash, action: i === 2 ? 'edit' : 'pick' }));
    const res = await start(steps);
    expect(await res.json()).toEqual({ ok: true, stopped: 'edit' });
    const status = await json(await server.get('/api/status'));
    expect(status.operations).toEqual(['rebase']);
    expect(status.editStop.hash).toBe(commits[2]);
    expect(sh(repo, 'log', '-1', '--format=%s').trim()).toBe('c3');

    write(repo, 'f3.txt', 'v3 amended\n');
    sh(repo, 'add', 'f3.txt');
    expect((await server.post('/api/operation', { action: 'amend-continue' })).status).toBe(200);
    expect((await json(await server.get('/api/status'))).operations).toEqual([]);
    expect(log().slice(0, 3)).toEqual(['c5', 'c4', 'c3']);
    expect(sh(repo, 'show', 'HEAD~2:f3.txt')).toBe('v3 amended\n');
    expect(planExists()).toBe(false);
  });

  // Dropping c2 (which creates f2) while keeping c6 (which edits f2) gives exactly one conflict
  function addConflictingCommits() {
    write(repo, 'f2.txt', 'v2 edited\n');
    sh(repo, 'commit', '-qam', 'c6 edits f2');
    write(repo, 'f3.txt', 'v3 edited\n');
    sh(repo, 'commit', '-qam', 'c7 edits f3');
    return {
      base: sh(repo, 'rev-parse', 'HEAD~7').trim(),
      commits: sh(repo, 'rev-list', '--reverse', 'HEAD~7..HEAD').trim().split('\n'),
    };
  }

  it('refuses amend-continue when the rebase stopped on a conflict, not an edit', async () => {
    const { base: from, commits } = addConflictingCommits();
    const res = await server.post('/api/rebase', {
      base: from,
      confirm: true,
      steps: commits.map((hash, i) => ({ hash, action: i === 1 ? 'drop' : 'pick' })),
    });
    expect(await res.json()).toEqual({ ok: true, stopped: 'conflict' });
    expect((await server.post('/api/operation', { action: 'amend-continue' })).status).toBe(409);
    expect((await server.post('/api/operation', { action: 'abort', confirm: true })).status).toBe(200);
    expect(planExists()).toBe(false);
  });

  it('applies a planned reword after resolving a conflict earlier in the rebase', async () => {
    const { base: from, commits } = addConflictingCommits();
    const res = await server.post('/api/rebase', {
      base: from,
      confirm: true,
      steps: commits.map((hash, i) => ({
        hash,
        action: i === 1 ? 'drop' : i === 6 ? 'reword' : 'pick',
        ...(i === 6 ? { message: 'seven, renamed after the conflict' } : {}),
      })),
    });
    expect(await res.json()).toEqual({ ok: true, stopped: 'conflict' });
    expect(planExists()).toBe(true);

    write(repo, 'f2.txt', 'v2 edited\n');
    sh(repo, 'add', 'f2.txt');
    expect((await server.post('/api/operation', { action: 'continue' })).status).toBe(200);
    expect((await json(await server.get('/api/status'))).operations).toEqual([]);
    expect(log()[0]).toBe('seven, renamed after the conflict');
    expect(planExists()).toBe(false);
  });

  it('refuses unsafe starts', async () => {
    const steps = range().map((hash) => ({ hash, action: 'pick' }));
    expect((await server.post('/api/rebase', { base: base(), steps })).status).toBe(400);
    expect((await start(steps.map((s, i) => (i === 1 ? { ...s, action: 'exec' } : s)))).status).toBe(400);
    expect((await server.post('/api/rebase', { base: sh(repo, 'rev-parse', 'HEAD').trim(), steps: [], confirm: true })).status).toBe(409);

    write(repo, 'f1.txt', 'dirty\n');
    expect((await start(steps)).status).toBe(409);
    sh(repo, 'checkout', '--', 'f1.txt');

    sh(repo, 'switch', '-q', '--detach', 'HEAD');
    expect((await start(steps)).status).toBe(409);
    sh(repo, 'switch', '-q', 'main');

    sh(repo, 'switch', '-q', '-c', 'side', 'HEAD~2');
    write(repo, 'side.txt', 's\n');
    sh(repo, 'add', '.');
    sh(repo, 'commit', '-q', '-m', 'side');
    const sideTip = sh(repo, 'rev-parse', 'HEAD').trim();
    sh(repo, 'switch', '-q', 'main');
    expect((await server.post('/api/rebase', { base: sideTip, steps, confirm: true })).status).toBe(409);

    sh(repo, 'merge', '-q', '--no-ff', '-m', 'merge side', 'side');
    const withMerge = sh(repo, 'rev-list', '--reverse', 'HEAD~6..HEAD').trim().split('\n');
    const planRes = await json(await server.get(`/api/rebase/plan?base=${base()}`));
    expect(planRes.merges).toBe(1);
    const res = await server.post('/api/rebase', {
      base: base(),
      confirm: true,
      steps: withMerge.map((hash) => ({ hash, action: 'pick' })),
    });
    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatch(/merge commits/);
  });

  it('refuses to start while another operation is in progress', async () => {
    sh(repo, 'switch', '-q', '-c', 'other', 'HEAD~1');
    write(repo, 'f5.txt', 'other\n');
    sh(repo, 'add', '.');
    sh(repo, 'commit', '-q', '-m', 'other');
    sh(repo, 'switch', '-q', 'main');
    try {
      sh(repo, 'merge', '-q', 'other');
    } catch {
      // the conflict is the point of this test
    }
    const res = await start(range().map((hash) => ({ hash, action: 'pick' })));
    expect(res.status).toBe(409);
  });
});

