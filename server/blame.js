import { HttpError, one, safePath } from './validate.js';

const MAX_LINES = 5000;
const HEADER = /^([0-9a-f]{40}) \d+ \d+/;
export const UNCOMMITTED = '0'.repeat(40);

// git blame --line-porcelain: for every line a header, the commit's fields, and the line itself after a tab
export function parseBlame(text) {
  const commits = {};
  const lines = [];
  let current = null;
  for (const row of text.split('\n')) {
    if (current === null) {
      const header = HEADER.exec(row);
      if (header) current = { hash: header[1], fields: {} };
      continue;
    }
    if (row.startsWith('\t')) {
      const { hash, fields } = current;
      if (!Object.hasOwn(commits, hash)) {
        commits[hash] = {
          author: fields.author ?? '',
          time: Number(fields['author-time'] ?? 0),
          summary: fields.summary ?? '',
          boundary: Object.hasOwn(fields, 'boundary'),
        };
      }
      lines.push({ hash, text: row.slice(1) });
      current = null;
      continue;
    }
    const space = row.indexOf(' ');
    const key = space < 0 ? row : row.slice(0, space);
    current.fields[key] = space < 0 ? '' : row.slice(space + 1);
  }
  return { lines, commits };
}

export function blameRoutes({ run, resolveCommit }) {
  return {
    // Who last changed each line of a file, in the working copy or as it was at a commit
    'GET /api/blame': async ({ query }) => {
      const path = safePath(one(query, 'path'));
      const revision = query.has('hash') ? [await resolveCommit(one(query, 'hash'))] : [];
      const res = await run(['blame', '--line-porcelain', ...revision, '--', path], { ok: [0, 128], max: 64 * 1024 * 1024 });
      if (res.code !== 0) {
        throw new HttpError(/no such path|does not exist|no such file/i.test(res.stderr) ? 404 : 409, 'This file has no history here: it is new or not tracked');
      }
      const { lines, commits } = parseBlame(res.stdout);
      return { lines: lines.slice(0, MAX_LINES), commits, total: lines.length, truncated: lines.length > MAX_LINES };
    },
  };
}
