import { createHash } from 'node:crypto';
import { HttpError } from './validate.js';

// Fixed prefixes and no relative paths, so a user's diff.noprefix or diff.relative config cannot break git apply
export const PATCH_DIFF_FLAGS = ['--no-color', '--no-ext-diff', '--src-prefix=a/', '--dst-prefix=b/', '--no-relative'];
const MAX_DIFF_CHARS = 500_000;

export const cap = (text) =>
  text.length > MAX_DIFF_CHARS ? { text: text.slice(0, MAX_DIFF_CHARS), truncated: true } : { text, truncated: false };

export function withHunks(text) {
  const capped = cap(text);
  return { ...capped, hunks: capped.truncated ? [] : publicHunks(text) };
}

export function workingDiffArgs(area, path) {
  const commands = {
    staged: ['diff', '--cached', ...PATCH_DIFF_FLAGS, '--', path],
    unstaged: ['diff', ...PATCH_DIFF_FLAGS, '--', path],
    untracked: ['diff', '--no-index', '--no-color', '--no-ext-diff', '--', '/dev/null', path],
  };
  if (!Object.hasOwn(commands, area)) throw new HttpError(400, 'area must be staged, unstaged or untracked');
  return commands[area];
}

const hunkId = (header, body) => createHash('sha256').update(header).update('\0').update(body).digest('hex').slice(0, 16);

// Splits a single-file diff into its header and hunks. Anything else (several files, binary, no hunks) has no hunks.
export function splitHunks(text) {
  const lines = text.split('\n');
  if (lines.at(-1) === '') lines.pop();
  if (lines.filter((l) => l.startsWith('diff --git ')).length > 1) return { header: '', hunks: [] };
  // combined diffs of conflicted files (diff --cc, @@@ headers) cannot be applied hunk by hunk
  if (lines.some((l) => l.startsWith('diff --cc ') || l.startsWith('@@@'))) return { header: '', hunks: [] };

  const first = lines.findIndex((l) => l.startsWith('@@'));
  if (first < 0) return { header: '', hunks: [] };
  const header = `${lines.slice(0, first).join('\n')}\n`;

  const hunks = [];
  let start = first;
  for (let i = first + 1; i <= lines.length; i += 1) {
    if (i === lines.length || lines[i].startsWith('@@')) {
      const body = `${lines.slice(start, i).join('\n')}\n`;
      hunks.push({ index: hunks.length, line: start, body, id: hunkId(header, body) });
      start = i;
    }
  }
  return { header, hunks };
}

export function publicHunks(text) {
  return splitHunks(text).hunks.map(({ index, line, id }) => ({ index, line, id }));
}

export function hunkPatch(text, index, id) {
  const { header, hunks } = splitHunks(text);
  const hunk = hunks[index];
  if (!hunk || hunk.id !== id) return null;
  return header + hunk.body;
}
