// Run by the post-commit hook Legit installs (server/ai.js). When Claude Code made the commit, git runs
// this inside its Bash tool, which sets CLAUDECODE and CLAUDE_CODE_SESSION_ID; the model comes from the
// end of that session's log. The note holds the agent and model only, never prompts or code.
import { execFileSync } from 'node:child_process';
import { closeSync, openSync, readdirSync, readSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { cleanModel, defaultAgentLogDir } from '../server/agent-logs.js';

const TAIL_BYTES = 4 * 1024 * 1024;
const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function lastModel(text) {
  const lines = text.split('\n');
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    if (!lines[i].includes('"assistant"')) continue;
    try {
      const entry = JSON.parse(lines[i]);
      const model = entry.type === 'assistant' ? cleanModel(entry.message?.model) : null;
      if (model) return model;
    } catch {
      // the first line of a tail is usually cut in half
    }
  }
  return null;
}

function tail(path) {
  const size = statSync(path).size;
  const length = Math.min(size, TAIL_BYTES);
  const buffer = Buffer.alloc(length);
  const fd = openSync(path, 'r');
  try {
    readSync(fd, buffer, 0, length, size - length);
  } finally {
    closeSync(fd);
  }
  return buffer.toString('utf8');
}

function jsonlUnder(dir, depth = 0, found = []) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return found;
  }
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory() && depth < 2) jsonlUnder(full, depth + 1, found);
    else if (entry.isFile() && entry.name.endsWith('.jsonl')) found.push(full);
  }
  return found;
}

// The session log and the logs of its sub-agents, the most recently written first
export function sessionFiles(dir, id) {
  const files = [];
  let projects = [];
  try {
    projects = readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory());
  } catch {
    return files;
  }
  for (const project of projects) {
    const main = join(dir, project.name, `${id}.jsonl`);
    try {
      statSync(main);
      files.push(main);
    } catch {
      continue;
    }
    files.push(...jsonlUnder(join(dir, project.name, id)));
  }
  return files
    .map((path) => ({ path, mtime: statSync(path).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime)
    .map((f) => f.path);
}

export function noteFor(env, dir = defaultAgentLogDir(env)) {
  if (env.CLAUDECODE !== '1') return null;
  let model = null;
  const id = env.CLAUDE_CODE_SESSION_ID;
  if (typeof id === 'string' && SESSION_ID.test(id)) {
    for (const file of sessionFiles(dir, id)) {
      model = lastModel(tail(file));
      if (model) break;
    }
  }
  return `AI-Agent: Claude Code\n${model ? `AI-Model: ${model}\n` : ''}`;
}

function main() {
  try {
    const note = noteFor(process.env);
    if (note) execFileSync('git', ['notes', '--ref=ai', 'add', '-f', '-F', '-', 'HEAD'], { input: note, stdio: ['pipe', 'ignore', 'ignore'] });
  } catch {
    // A missing note must never get in the way of the commit, which is already made
  }
}

if (process.argv[1] && import.meta.filename === process.argv[1]) main();
