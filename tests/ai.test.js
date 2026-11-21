import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createAgentLogs, readLine } from '../server/agent-logs.js';
import { markerOf, noteOf } from '../server/ai.js';
import { lastModel, noteFor } from '../scripts/ai-note.js';
import { makeRepo, sh, startServer, waitFor, write } from './helpers.js';

const SECRET = 'TOP-SECRET-PROMPT-TEXT';
const SESSION = '0f8fad5b-d9cb-469f-a165-70867728950e';
const BASE = 1_800_000_000;

const json = async (res) => res.json();

function assistant(t, model, tools, cwd) {
  return JSON.stringify({
    type: 'assistant',
    timestamp: new Date(t).toISOString(),
    cwd,
    message: { model, content: [{ type: 'text', text: SECRET }, ...tools.map((tool, i) => ({ type: 'tool_use', id: tool.id ?? `tu_${t}_${i}`, ...tool }))] },
  });
}

function result(t, id, text) {
  return JSON.stringify({
    type: 'user',
    timestamp: new Date(t).toISOString(),
    message: { content: [{ type: 'tool_result', tool_use_id: id, content: text }] },
  });
}

const prompt = (t) => JSON.stringify({ type: 'user', timestamp: new Date(t).toISOString(), message: { content: SECRET } });

function logDir() {
  return mkdtempSync(join(tmpdir(), 'legit-agent-logs-'));
}

function writeLog(dir, name, lines) {
  mkdirSync(join(dir, 'project'), { recursive: true });
  const path = join(dir, 'project', name);
  writeFileSync(path, `${lines.join('\n')}\n`);
  return path;
}

// Commits with chosen dates and identity, outside the developer's git config and agent environment
function commitAt(dir, seconds, message, { author = 'Dev <dev@example.com>', env = {} } = {}) {
  const [, name, email] = /^(.*) <(.*)>$/.exec(author);
  const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(CLAUDE|AI_AGENT)/.test(k)));
  execFileSync('git', ['add', '-A'], { cwd: dir, env: { ...clean, GIT_CONFIG_GLOBAL: '/dev/null' } });
  execFileSync('git', ['commit', '-q', '--allow-empty', '-F', '-'], {
    cwd: dir,
    input: message,
    env: {
      ...clean,
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_AUTHOR_NAME: name,
      GIT_AUTHOR_EMAIL: email,
      GIT_COMMITTER_NAME: name,
      GIT_COMMITTER_EMAIL: email,
      GIT_AUTHOR_DATE: `@${seconds} +0000`,
      GIT_COMMITTER_DATE: `@${seconds} +0000`,
      ...env,
    },
  });
  return sh(dir, 'rev-parse', 'HEAD').trim();
}

describe('commit markers and notes', () => {
  const marker = (fields) => markerOf({ author: 'Dev', email: 'dev@example.com', trailers: '', body: '', ...fields });

  it('reads agents and models from trailers and authors', () => {
    expect(marker({ trailers: 'Co-Authored-By: Claude <noreply@anthropic.com>' })).toEqual({ agent: 'Claude Code', model: null, source: 'trailer' });
    expect(marker({ trailers: 'Co-authored-by: Claude Opus 4.1 <noreply@anthropic.com>' })).toMatchObject({ model: 'Claude Opus 4.1' });
    expect(marker({ trailers: 'Co-authored-by: Copilot <198982749+Copilot@users.noreply.github.com>' })).toMatchObject({ agent: 'GitHub Copilot' });
    expect(marker({ trailers: 'AI-Model: gpt-5-codex' })).toMatchObject({ model: 'gpt-5-codex', source: 'trailer' });
    expect(marker({ author: 'Dev (aider)' })).toMatchObject({ agent: 'aider', source: 'author' });
    expect(marker({ author: 'Claude', email: 'noreply@anthropic.com' })).toMatchObject({ agent: 'Claude Code', source: 'author' });
    expect(marker({ body: 'fix\n\n🤖 Generated with [Claude Code](https://claude.com/claude-code)\n' })).toMatchObject({ agent: 'Claude Code', model: null });
  });

  it('does not take a person called Claude or an ordinary co-author for an agent', () => {
    expect(marker({ trailers: 'Co-authored-by: Claude Smith <claude@gmail.com>' })).toBe(null);
    expect(marker({ author: 'Claude Monet', email: 'claude@example.com' })).toBe(null);
    expect(marker({ trailers: 'Signed-off-by: Dev <dev@example.com>' })).toBe(null);
  });

  it('reads the note the hook writes and cleans what it shows', () => {
    expect(noteOf('AI-Agent: Claude Code\nAI-Model: claude-opus-5-5\n')).toEqual({ agent: 'Claude Code', model: 'claude-opus-5-5', source: 'notes' });
    expect(noteOf('AI-Agent: Claude Code\n')).toEqual({ agent: 'Claude Code', model: null, source: 'notes' });
    expect(noteOf('AI-Model: bad\u0007model\n').model).toBe('badmodel');
    expect(noteOf('just a note')).toBe(null);
  });
});

describe('reading agent logs', () => {
  it('keeps times, models, edited paths and commit windows, and nothing that was said or run', () => {
    const file = { edits: [], commits: [], pending: {} };
    const t = BASE * 1000;
    readLine(prompt(t), file);
    readLine(assistant(t + 1, 'claude-opus-5-5', [{ name: 'Edit', input: { file_path: '/w/repo/a.js', old_string: SECRET, new_string: SECRET } }]), file);
    readLine(assistant(t + 2, 'claude-opus-5-5', [{ id: 'c1', name: 'Bash', input: { command: `cd /w/repo && git add . && git commit -m "${SECRET}"` } }], '/w'), file);
    readLine(result(t + 3, 'c1', `[main 1a2b3c4] ${SECRET}\n 1 file changed`), file);
    readLine(assistant(t + 4, '<synthetic>', [{ name: 'Write', input: { file_path: '/w/repo/b.js' } }]), file);
    readLine(assistant(t + 5, 'claude-opus-5-5', [{ name: 'Bash', input: { command: 'git log --oneline -3' } }]), file);
    readLine('{not json', file);

    expect(file.edits).toEqual([{ t: t + 1, model: 'claude-opus-5-5', path: '/w/repo/a.js' }]);
    expect(file.commits).toEqual([{ start: t + 2, end: t + 3, model: 'claude-opus-5-5', cwd: '/w', dirs: ['/w/repo'], hashes: ['1a2b3c4'] }]);
    expect(JSON.stringify(file)).not.toContain(SECRET);
  });

  it('reads only what was added since the last scan, waits for a cut-off line and starts over on a replaced file', async () => {
    const dir = logDir();
    const t = BASE * 1000;
    const path = writeLog(dir, `${SESSION}.jsonl`, [assistant(t, 'm1', [{ name: 'Write', input: { file_path: '/w/a' } }])]);
    const logs = createAgentLogs({ dir });
    logs.setEnabled(true);
    await logs.refresh();
    expect(logs.events().edits.map((e) => e.path)).toEqual(['/w/a']);

    const next = assistant(t + 1, 'm2', [{ name: 'Write', input: { file_path: '/w/b' } }]);
    appendFileSync(path, next.slice(0, 40));
    await logs.refresh();
    expect(logs.events().edits).toHaveLength(1);
    appendFileSync(path, `${next.slice(40)}\n`);
    await logs.refresh();
    expect(logs.events().edits.map((e) => e.model)).toEqual(['m1', 'm2']);

    writeFileSync(path, `${assistant(t + 2, 'm3', [{ name: 'Write', input: { file_path: '/w/c' } }])}\n`);
    await logs.refresh();
    expect(logs.events().edits.map((e) => e.model)).toEqual(['m3']);
  });

  it('keeps the index and the setting in its folder, and deletes the index when switched off', async () => {
    const dir = logDir();
    const store = mkdtempSync(join(tmpdir(), 'legit-store-'));
    writeLog(dir, `${SESSION}.jsonl`, [prompt(BASE * 1000), assistant(BASE * 1000, 'm1', [{ name: 'Write', input: { file_path: '/w/a' } }])]);
    const first = createAgentLogs({ dir, store });
    expect(first.status().enabled).toBe(false);
    expect(first.events().edits).toEqual([]);
    first.setEnabled(true);
    await first.refresh();

    const index = join(store, 'agent-index.json');
    expect(readFileSync(index, 'utf8')).not.toContain(SECRET);
    expect(statSync(index).mode & 0o077).toBe(0);
    const second = createAgentLogs({ dir, store });
    expect(second.status()).toMatchObject({ enabled: true, files: 1 });
    expect(second.events().edits).toHaveLength(1);

    second.setEnabled(false);
    expect(existsSync(index)).toBe(false);
    expect(createAgentLogs({ dir, store }).status().enabled).toBe(false);
  });
});

describe('GET /api/ai', () => {
  let repo;
  let dir;
  let server;
  const hashes = {};

  beforeEach(async () => {
    repo = makeRepo();
    dir = logDir();
    hashes.human = commitAt(repo, BASE, 'by hand');
    write(repo, 'agent.txt', 'x\n');
    hashes.agent = commitAt(repo, BASE + 100, 'by the agent');
    write(repo, 'edited.txt', 'x\n');
    write(repo, 'own.txt', 'x\n');
    hashes.estimated = commitAt(repo, BASE + 200, 'by hand after agent edits');
    hashes.trailer = commitAt(repo, BASE + 300, 'feat: x\n\nCo-authored-by: Claude Sonnet 4.5 <noreply@anthropic.com>\n');
    hashes.noted = commitAt(repo, BASE + 400, 'noted');
    sh(repo, 'notes', '--ref=ai', 'add', '-m', 'AI-Agent: Claude Code\nAI-Model: claude-from-note', hashes.noted);
    hashes.printed = commitAt(repo, BASE + 500, 'printed');

    const ms = (s) => s * 1000;
    writeLog(dir, `${SESSION}.jsonl`, [
      prompt(ms(BASE)),
      assistant(ms(BASE + 99.5), 'claude-agent', [{ id: 'c1', name: 'Bash', input: { command: `git commit -m "${SECRET}"` } }], repo),
      result(ms(BASE + 100.5), 'c1', 'done'),
      assistant(ms(BASE + 150), 'claude-editor', [{ name: 'Edit', input: { file_path: join(repo, 'edited.txt'), new_string: SECRET } }]),
      assistant(ms(BASE + 600), 'claude-printer', [{ id: 'c2', name: 'Bash', input: { command: 'git commit -q -m x' } }], '/somewhere/else'),
      result(ms(BASE + 601), 'c2', `[main ${hashes.printed.slice(0, 7)}] printed`),
    ]);
    server = await startServer(repo, { agentLogDir: dir });
  });
  afterEach(() => server.close());

  const ask = async () => {
    const query = Object.values(hashes).map((h) => `hash=${h}`).join('&');
    return json(await server.get(`/api/ai?${query}`));
  };

  it('uses commit markers and notes while the agent logs are off', async () => {
    const { commits, agentLogs } = await ask();
    expect(agentLogs).toBe(false);
    expect(commits[hashes.trailer]).toEqual({ agent: 'Claude Code', model: 'Claude Sonnet 4.5', source: 'trailer' });
    expect(commits[hashes.noted]).toEqual({ agent: 'Claude Code', model: 'claude-from-note', source: 'notes' });
    expect(commits[hashes.human]).toBe(null);
    expect(commits[hashes.agent]).toBe(null);
  });

  it('matches agent commits exactly and estimates hand commits from edited files once the logs are on', async () => {
    expect((await server.post('/api/ai/agent-logs', { enabled: true })).status).toBe(200);
    await waitFor(async () => (await json(await server.get('/api/ai/agent-logs'))).indexedAt);
    const body = await ask();
    const { commits } = body;
    expect(commits[hashes.agent]).toEqual({ agent: 'Claude Code', model: 'claude-agent', source: 'log', confidence: 'exact' });
    expect(commits[hashes.printed]).toMatchObject({ model: 'claude-printer', confidence: 'exact' });
    expect(commits[hashes.estimated]).toEqual({ agent: 'Claude Code', model: 'claude-editor', source: 'log', confidence: 'estimated', edited: 1, files: 2 });
    expect(commits[hashes.human]).toBe(null);
    expect(commits[hashes.noted].source).toBe('notes');
    expect(JSON.stringify(body)).not.toContain(SECRET);
  });

  it('validates the commit list', async () => {
    expect((await server.get('/api/ai')).status).toBe(400);
    expect((await server.get('/api/ai?hash=--all')).status).toBe(400);
    const many = Array.from({ length: 501 }, (_, i) => `hash=${i.toString(16).padStart(7, '0')}`).join('&');
    expect((await server.get(`/api/ai?${many}`)).status).toBe(400);
    expect((await server.post('/api/ai/agent-logs', { enabled: 'yes' })).status).toBe(400);
    expect(await json(await server.get('/api/ai?hash=abcdef0'))).toMatchObject({ commits: {} });
  });
});

describe('GET /api/ai across worktrees', () => {
  it('estimates a commit made in a linked worktree from edits in that worktree', async () => {
    const repo = makeRepo();
    const linked = join(repo, '..', 'wörk tree');
    sh(repo, 'worktree', 'add', '-q', '-b', 'side', linked);
    commitAt(linked, BASE, 'base of side');
    write(linked, 'side.txt', 'x\n');
    const dir = logDir();
    writeLog(dir, `${SESSION}.jsonl`, [assistant((BASE + 50) * 1000, 'claude-side', [{ name: 'Write', input: { file_path: join(linked, 'side.txt') } }])]);
    const hash = commitAt(linked, BASE + 100, 'side by hand');

    const server = await startServer(repo, { agentLogDir: dir });
    try {
      await server.post('/api/ai/agent-logs', { enabled: true });
      await waitFor(async () => (await json(await server.get('/api/ai/agent-logs'))).indexedAt);
      const { commits } = await json(await server.get(`/api/ai?hash=${hash}`));
      expect(commits[hash]).toMatchObject({ model: 'claude-side', confidence: 'estimated', edited: 1, files: 1 });
    } finally {
      await server.close();
    }
  });
});

describe('post-commit hook', () => {
  let repo;
  let server;
  beforeEach(async () => {
    repo = makeRepo();
    server = await startServer(repo);
  });
  afterEach(() => server.close());
  const hookPath = () => join(repo, '.git', 'hooks', 'post-commit');

  it('installs, records the model of a Claude Code commit in git notes, and removes itself', async () => {
    expect(await json(await server.get('/api/ai/hook'))).toMatchObject({ installed: false, blocked: null });
    const installed = await json(await server.post('/api/ai/hook', { action: 'install' }));
    expect(installed.installed).toBe(true);
    expect(statSync(hookPath()).mode & 0o111).not.toBe(0);

    const config = logDir();
    mkdirSync(join(config, 'projects', 'p'), { recursive: true });
    writeFileSync(join(config, 'projects', 'p', `${SESSION}.jsonl`), `${prompt(1)}\n${assistant(2, 'claude-hooked', [])}\n`);
    write(repo, 'by-agent.txt', 'x\n');
    const agentCommit = commitAt(repo, BASE, 'agent', { env: { CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: SESSION, CLAUDE_CONFIG_DIR: config } });
    expect(sh(repo, 'notes', '--ref=ai', 'show', agentCommit)).toBe('AI-Agent: Claude Code\nAI-Model: claude-hooked\n');

    const handCommit = commitAt(repo, BASE + 10, 'by hand');
    expect(() => execFileSync('git', ['notes', '--ref=ai', 'show', handCommit], { cwd: repo, stdio: 'pipe' })).toThrow();

    const answer = await json(await server.get(`/api/ai?hash=${agentCommit}`));
    expect(answer.commits[agentCommit]).toMatchObject({ model: 'claude-hooked', source: 'notes' });

    expect((await json(await server.post('/api/ai/hook', { action: 'remove' }))).installed).toBe(false);
    expect(existsSync(hookPath())).toBe(false);
  });

  it('never replaces another hook or a shared hooks folder', async () => {
    mkdirSync(join(repo, '.git', 'hooks'), { recursive: true });
    writeFileSync(hookPath(), '#!/bin/sh\necho mine\n');
    const res = await server.post('/api/ai/hook', { action: 'install' });
    expect(res.status).toBe(409);
    expect((await json(res)).error).toContain('ai-note.js');
    expect(readFileSync(hookPath(), 'utf8')).toBe('#!/bin/sh\necho mine\n');
    expect((await server.post('/api/ai/hook', { action: 'remove' })).status).toBe(409);
    expect(existsSync(hookPath())).toBe(true);

    sh(repo, 'config', 'core.hooksPath', '.husky');
    expect((await json(await server.get('/api/ai/hook'))).blocked).toContain('core.hooksPath');
    expect((await server.post('/api/ai/hook', { action: 'install' })).status).toBe(409);
    expect((await server.post('/api/ai/hook', { action: 'other' })).status).toBe(400);
  });
});

describe('hook script', () => {
  it('falls back to node on PATH when the recorded binary is gone, and quotes paths', async () => {
    const { hookScript } = await import('../server/ai.js');
    const script = hookScript({ node: "/gone/it's/node", script: '/legit/scripts/ai-note.js' });
    expect(script.split('\n')[2]).toBe(`n='/gone/it'\\''s/node'; [ -x "$n" ] || n=node; "$n" '/legit/scripts/ai-note.js' 2>/dev/null || true`);
    const out = execFileSync('sh', ['-c', `${script.split('\n')[2].replace("'/legit/scripts/ai-note.js'", '-e "console.log(42)"').replace(' 2>/dev/null', '')}`], { encoding: 'utf8' });
    expect(out.trim()).toBe('42');
  });
});

describe('ai-note script', () => {
  it('finds the last real model of a session and writes nothing outside Claude Code', () => {
    expect(lastModel(`garbage half line"assistant"\n${assistant(1, 'first', [])}\n${assistant(2, 'second', [])}\n${assistant(3, '<synthetic>', [])}\n`)).toBe('second');
    expect(noteFor({})).toBe(null);
    expect(noteFor({ CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: '../../etc/passwd' }, logDir())).toBe('AI-Agent: Claude Code\n');
  });
});
