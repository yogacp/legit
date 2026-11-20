import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { cleanModel } from './agent-logs.js';
import { HttpError, safeHash } from './validate.js';

export const NOTES_REF = 'refs/notes/ai';
const MAX_HASHES = 500;
const HOOK_MARK = '# legit-ai-note';
const FORMAT = '--format=%H%x1f%P%x1f%an%x1f%ae%x1f%ct%x1f%(trailers:only,unfold)%x1f%N%x1f%B%x1e';
// A commit made by hand gets an estimate only from edits made since its parent, and never more than a day back
const ESTIMATE_WINDOW_MS = 24 * 60 * 60 * 1000;
// Commit times are whole seconds; the tool call times are milliseconds
const SLACK_MS = 1000;

const AGENTS = [
  // By the address only: a person called Claude is not an agent
  { agent: 'Claude Code', test: (name, email) => /^noreply@anthropic\.com$/i.test(email) },
  { agent: 'GitHub Copilot', test: (name, email) => /copilot/i.test(name) || /copilot/i.test(email) },
  { agent: 'Cursor', test: (name, email) => /@cursor\.(com|sh)$/i.test(email) || /^cursor\b/i.test(name) },
  { agent: 'Devin', test: (name, email) => /devin-ai-integration/i.test(`${name} ${email}`) },
];
const MODEL_TRAILERS = new Set(['ai-model', 'assisted-by', 'generated-by']);

function personOf(value) {
  const match = /^(.*?)\s*<([^>]*)>\s*$/.exec(value.trim());
  return match ? { name: match[1].trim(), email: match[2].trim() } : { name: value.trim(), email: '' };
}

function agentOf(name, email) {
  return AGENTS.find((a) => a.test(name, email))?.agent ?? null;
}

// Claude Code signs as "Claude <…>" or with the model, "Claude Opus 4.1 <…>"
function modelFromName(agent, name) {
  if (agent !== 'Claude Code' || !/^claude\s+\S/i.test(name)) return null;
  return cleanModel(name);
}

export function markerOf({ author, email, trailers, body }) {
  for (const line of trailers.split('\n')) {
    const colon = line.indexOf(':');
    if (colon < 0) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();
    if (MODEL_TRAILERS.has(key)) {
      const model = cleanModel(value.replace(/\s*<[^>]*>\s*$/, ''));
      if (model) return { agent: agentOf(model, '') ?? 'AI assistant', model, source: 'trailer' };
    }
    if (key === 'co-authored-by') {
      const person = personOf(value);
      const agent = agentOf(person.name, person.email);
      if (agent) return { agent, model: modelFromName(agent, person.name), source: 'trailer' };
    }
  }
  if (/\(aider\)$/i.test(author)) return { agent: 'aider', model: null, source: 'author' };
  const byAuthor = agentOf(author, email);
  if (byAuthor) return { agent: byAuthor, model: modelFromName(byAuthor, author), source: 'author' };
  if (/Generated with \[?Claude Code\]?/i.test(body)) return { agent: 'Claude Code', model: null, source: 'trailer' };
  return null;
}

export function noteOf(text) {
  const field = (key) => new RegExp(`^${key}:\\s*(.+)$`, 'im').exec(text)?.[1];
  const model = cleanModel(field('AI-Model'));
  const agent = cleanModel(field('AI-Agent'));
  return model || agent ? { agent: agent ?? 'AI assistant', model, source: 'notes' } : null;
}

export function parseAiLog(raw) {
  return raw
    .split('\x1e')
    .map((chunk) => chunk.replace(/^\n/, ''))
    .filter(Boolean)
    .map((chunk) => {
      const [hash, parents, author, email, time, trailers, note, body] = chunk.split('\x1f');
      return { hash, parents: parents ? parents.split(' ') : [], author, email, time: Number(time), trailers: trailers ?? '', note: note ?? '', body: body ?? '' };
    });
}

const inside = (root, path) => {
  const rel = relative(root, path);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
};
const insideAny = (roots, path) => typeof path === 'string' && roots.some((root) => inside(root, path));

// The commit happened inside the tool call that ran git commit in this repository, or git printed its hash there
export function exactMatch(commit, events, roots) {
  const at = commit.time * 1000;
  return events.find(
    (e) =>
      e.hashes.some((h) => commit.hash.startsWith(h)) ||
      (at >= e.start - SLACK_MS &&
        at <= (e.end ?? e.start + 10 * 60_000) + SLACK_MS &&
        (insideAny(roots, e.cwd) || e.dirs.some((d) => insideAny(roots, d)))),
  );
}

// Files of this commit that an agent edited between the parent commit and this one
export function estimate(changed, edits, roots, from, to) {
  const byFile = new Map();
  for (const edit of edits) {
    if (edit.t <= from || edit.t > to) continue;
    const root = roots.find((r) => inside(r, edit.path));
    if (!root) continue;
    const rel = relative(root, edit.path).split(sep).join('/');
    if (changed.includes(rel)) byFile.set(rel, edit.model);
  }
  if (byFile.size === 0) return null;
  const counts = new Map();
  for (const model of byFile.values()) counts.set(model, (counts.get(model) ?? 0) + 1);
  const model = [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0];
  return { agent: 'Claude Code', model, source: 'log', confidence: 'estimated', edited: byFile.size, files: changed.length };
}

const shellQuote = (value) => `'${value.replace(/'/g, `'\\''`)}'`;

// One line, so it can also be added to a hook the repository already has. Node falls back to the one on PATH
// when the recorded binary is gone (a Node upgrade moves it); a failure never prints into the commit output
export function hookScript({ node, script }) {
  const line = `n=${shellQuote(node)}; [ -x "$n" ] || n=node; "$n" ${shellQuote(script)} 2>/dev/null || true`;
  return `#!/bin/sh\n${HOOK_MARK}: written by Legit. Records the AI model of each commit in git notes (${NOTES_REF}).\n${line}\n`;
}

export function aiRoutes({ repo, run, out, exclusive, agentLogs, hook }) {
  async function worktreeRoots() {
    const roots = (await out(['worktree', 'list', '--porcelain']))
      .split('\n')
      .filter((line) => line.startsWith('worktree '))
      .map((line) => {
        try {
          return realpathSync(line.slice('worktree '.length));
        } catch {
          return null;
        }
      })
      .filter(Boolean);
    return roots.length > 0 ? roots : [repo];
  }

  async function changedFiles(hash) {
    return (await out(['diff-tree', '--no-commit-id', '-r', '--name-only', '-z', '--root', hash])).split('\0').filter(Boolean);
  }

  async function commitTime(hash) {
    return Number((await out(['log', '-1', '--format=%ct', hash])).trim()) * 1000;
  }

  async function hookState() {
    const custom = await run(['config', '--get', 'core.hooksPath'], { ok: [0, 1] });
    const path = resolve(repo, (await out(['rev-parse', '--git-path', 'hooks/post-commit'])).trim());
    const line = hook ? `${hookScript(hook).split('\n')[2]}` : null;
    if (custom.code === 0) return { installed: false, blocked: `This repository runs hooks from ${custom.stdout.trim()} (core.hooksPath).`, line, path };
    if (!existsSync(path)) return { installed: false, blocked: null, line, path };
    const ours = readFileSync(path, 'utf8').includes(HOOK_MARK);
    return { installed: ours, blocked: ours ? null : 'This repository already has a post-commit hook.', line, path };
  }

  return {
    'GET /api/ai': async ({ query }) => {
      const hashes = [...new Set(query.getAll('hash'))];
      if (hashes.length === 0 || hashes.length > MAX_HASHES) throw new HttpError(400, `Ask for 1 to ${MAX_HASHES} commits`);
      for (const hash of hashes) safeHash(hash);
      const raw = await out(['log', '--no-walk=unsorted', '--ignore-missing', '--no-notes', `--notes=${NOTES_REF}`, FORMAT, '--stdin'], { input: `${hashes.join('\n')}\n` });
      const commits = parseAiLog(raw);
      const events = agentLogs ? agentLogs.events() : { edits: [], commits: [] };
      const roots = events.edits.length + events.commits.length > 0 ? await worktreeRoots() : [repo];
      const edits = events.edits.filter((e) => insideAny(roots, e.path));

      const result = {};
      for (const commit of commits) {
        const note = noteOf(commit.note);
        const marker = markerOf(commit);
        const exact = exactMatch(commit, events.commits, roots);
        const fromLog = exact && { agent: 'Claude Code', model: exact.model, source: 'log', confidence: 'exact' };
        let found = note ?? (marker?.model ? marker : null) ?? fromLog ?? marker;
        if (!found && commit.parents.length <= 1) {
          const to = commit.time * 1000 + SLACK_MS;
          const from = commit.parents.length === 1 ? await commitTime(commit.parents[0]) : to - ESTIMATE_WINDOW_MS;
          const lower = Math.max(from, to - ESTIMATE_WINDOW_MS);
          if (edits.some((e) => e.t > lower && e.t <= to)) found = estimate(await changedFiles(commit.hash), edits, roots, lower, to);
        }
        result[commit.hash] = found ?? null;
      }
      return { commits: result, agentLogs: agentLogs?.status().enabled ?? false };
    },

    'GET /api/ai/hook': async () => hookState(),

    'POST /api/ai/hook': ({ body }) =>
      exclusive(async () => {
        if (!hook) throw new HttpError(500, 'The note script is not available');
        if (body.action !== 'install' && body.action !== 'remove') throw new HttpError(400, 'action must be install or remove');
        const state = await hookState();
        if (state.blocked) throw new HttpError(409, `${state.blocked} Add this line to it instead: ${state.line}`);
        if (body.action === 'install') {
          mkdirSync(dirname(state.path), { recursive: true });
          writeFileSync(state.path, hookScript(hook), { mode: 0o755 });
          chmodSync(state.path, 0o755);
        } else if (state.installed) {
          rmSync(state.path, { force: true });
        }
        return hookState();
      }),
  };
}

export const DEFAULT_HOOK = (projectDir) => ({ node: process.execPath, script: join(projectDir, 'scripts', 'ai-note.js') });
