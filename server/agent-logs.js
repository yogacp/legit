import { createReadStream, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';

// Bump when the stored shape changes; an index with another version is rebuilt from the logs
const INDEX_VERSION = 1;
const MAX_DEPTH = 4;
const STALE_MS = 30_000;
const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
const GIT_COMMIT = /\bgit\b(?:\s+-[Cc]\s+\S+)*\s+commit\b/;
// "[main 1a2b3c4] subject" or "[main (root-commit) 1a2b3c4] subject": what git commit prints for the commit it made
const COMMIT_LINE = /^\[[^\]\n]*? ([0-9a-f]{7,40})\]/gm;
const DIR_ARG = /(?:^|[\s;&|(])(?:cd|-C)\s+(?:"([^"]+)"|'([^']+)'|([^\s;&|)]+))/g;

export function defaultAgentLogDir(env = process.env, home = homedir()) {
  return join(env.CLAUDE_CONFIG_DIR || join(home, '.claude'), 'projects');
}

export function cleanModel(value) {
  if (typeof value !== 'string') return null;
  const model = value.replace(/[^\x20-\x7e]/g, '').trim().slice(0, 100);
  return model && model !== '<synthetic>' ? model : null;
}

function dirsOf(command, cwd, home) {
  const dirs = [];
  for (const match of command.matchAll(DIR_ARG)) {
    let dir = match[1] ?? match[2] ?? match[3];
    if (dir.startsWith('~')) dir = home + dir.slice(1);
    if (!isAbsolute(dir) && !(typeof cwd === 'string' && isAbsolute(cwd))) continue;
    dirs.push(resolve(isAbsolute(dir) ? dir : join(cwd, dir)));
  }
  return [...new Set(dirs)];
}

function resultText(part, entry) {
  const pieces = [];
  if (typeof part.content === 'string') pieces.push(part.content);
  else if (Array.isArray(part.content)) for (const p of part.content) if (typeof p?.text === 'string') pieces.push(p.text);
  if (typeof entry.toolUseResult?.stdout === 'string') pieces.push(entry.toolUseResult.stdout);
  return pieces.join('\n');
}

// Keeps only what attribution needs: times, models, edited paths, commit windows and the hashes git printed.
// Prompts, code, tool input and command text never leave this function.
export function readLine(line, file, home = homedir()) {
  if (!line.includes('"tool_use"') && !line.includes('"tool_result"')) return;
  let entry;
  try {
    entry = JSON.parse(line);
  } catch {
    return;
  }
  const content = entry?.message?.content;
  if (!Array.isArray(content)) return;
  const t = Date.parse(entry.timestamp);
  if (!Number.isFinite(t)) return;

  if (entry.type === 'assistant') {
    const model = cleanModel(entry.message.model);
    if (!model) return;
    for (const part of content) {
      if (part?.type !== 'tool_use') continue;
      if (EDIT_TOOLS.has(part.name)) {
        const path = part.input?.file_path ?? part.input?.notebook_path;
        if (typeof path === 'string' && isAbsolute(path)) file.edits.push({ t, model, path });
      } else if (part.name === 'Bash' && typeof part.input?.command === 'string' && GIT_COMMIT.test(part.input.command)) {
        const cwd = typeof entry.cwd === 'string' && isAbsolute(entry.cwd) ? entry.cwd : null;
        file.commits.push({ start: t, end: null, model, cwd, dirs: dirsOf(part.input.command, cwd, home), hashes: [] });
        if (typeof part.id === 'string') file.pending[part.id] = file.commits.length - 1;
      }
    }
  } else if (entry.type === 'user') {
    for (const part of content) {
      if (part?.type !== 'tool_result' || !Object.hasOwn(file.pending, part.tool_use_id)) continue;
      const commit = file.commits[file.pending[part.tool_use_id]];
      delete file.pending[part.tool_use_id];
      if (!commit) continue;
      commit.end = t;
      commit.hashes = [...new Set([...resultText(part, entry).matchAll(COMMIT_LINE)].map((m) => m[1]))];
    }
  }
}

const emptyFile = () => ({ size: 0, offset: 0, edits: [], commits: [], pending: {} });

// Logs only grow, so each file is read from where the last scan stopped, up to its last complete line
async function readFrom(path, file, size) {
  if (size <= file.offset) return;
  const stream = createReadStream(path, { start: file.offset, end: size - 1, encoding: 'utf8' });
  let rest = '';
  let consumed = file.offset;
  for await (const chunk of stream) {
    rest += chunk;
    let newline = rest.indexOf('\n');
    while (newline >= 0) {
      const line = rest.slice(0, newline);
      consumed += Buffer.byteLength(line, 'utf8') + 1;
      readLine(line, file);
      rest = rest.slice(newline + 1);
      newline = rest.indexOf('\n');
    }
  }
  file.offset = consumed;
}

async function listLogs(dir, depth = 0, found = []) {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return found;
  }
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory() && depth < MAX_DEPTH) await listLogs(full, depth + 1, found);
    else if (entry.isFile() && entry.name.endsWith('.jsonl')) found.push(full);
  }
  return found;
}

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
}

function writeJson(path, value) {
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, JSON.stringify(value), { mode: 0o600 });
  renameSync(tmp, path);
}

// Opt-in index of Claude Code session logs. store is the folder for the setting and the index, or null to keep both in memory
export function createAgentLogs({ dir = defaultAgentLogDir(), store = null, log = () => {} } = {}) {
  const settingsPath = store && join(store, 'ai-settings.json');
  const indexPath = store && join(store, 'agent-index.json');
  let enabled = Boolean(settingsPath && readJson(settingsPath)?.agentLogs === true);
  let index = { version: INDEX_VERSION, files: {} };
  let indexedAt = null;
  let error = null;
  let running = null;
  let flat = null;

  if (enabled && indexPath) {
    const saved = readJson(indexPath);
    if (saved?.version === INDEX_VERSION && saved.files && typeof saved.files === 'object') {
      index = saved;
      indexedAt = typeof saved.indexedAt === 'number' ? saved.indexedAt : null;
    }
  }

  function persist() {
    if (!store) return;
    mkdirSync(store, { recursive: true, mode: 0o700 });
    writeJson(settingsPath, { agentLogs: enabled });
    if (enabled) writeJson(indexPath, { ...index, indexedAt });
    else rmSync(indexPath, { force: true });
  }

  async function scan() {
    const started = performance.now();
    const paths = await listLogs(dir);
    for (const path of paths) {
      const info = await stat(path).catch(() => null);
      if (!info) continue;
      let file = index.files[path];
      // A file that shrank was replaced; read it again from the start
      if (!file || info.size < file.size) file = index.files[path] = emptyFile();
      if (info.size === file.size) continue;
      await readFrom(path, file, info.size);
      file.size = info.size;
    }
    indexedAt = Date.now();
    flat = null;
    persist();
    log({ level: 'info', event: 'agent_logs_indexed', files: paths.length, duration_ms: Math.round(performance.now() - started) });
  }

  function refresh() {
    if (!enabled) return Promise.resolve();
    running ??= scan()
      .then(() => {
        error = null;
      })
      .catch((err) => {
        error = 'Could not read the agent logs';
        log({ level: 'error', event: 'agent_logs_failed', message: String(err?.message ?? err) });
      })
      .finally(() => {
        running = null;
      });
    return running;
  }

  return {
    status: () => ({
      enabled,
      available: existsSync(dir),
      dir,
      indexing: Boolean(running),
      indexedAt,
      files: Object.keys(index.files).length,
      error,
    }),

    setEnabled(value) {
      enabled = value === true;
      if (!enabled) {
        index = { version: INDEX_VERSION, files: {} };
        indexedAt = null;
        flat = null;
      }
      persist();
      if (enabled) refresh();
    },

    refresh,

    // Answers from what is indexed now and starts a background scan when that is older than STALE_MS
    events() {
      if (!enabled) return { edits: [], commits: [] };
      if (!running && (indexedAt === null || Date.now() - indexedAt > STALE_MS)) refresh();
      if (!flat) {
        const files = Object.values(index.files);
        flat = { edits: files.flatMap((f) => f.edits), commits: files.flatMap((f) => f.commits) };
      }
      return flat;
    },
  };
}
