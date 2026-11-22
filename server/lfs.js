import { HttpError, requireConfirm } from './validate.js';

const PATTERN = /^[A-Za-z0-9._*?[\]{},/+@~-]{1,200}$/;
const MAX_SAMPLE = 100;

export function cleanPattern(value) {
  if (typeof value !== 'string' || !PATTERN.test(value) || value.startsWith('-') || value.includes('..')) {
    throw new HttpError(400, 'Use a file pattern such as *.psd or assets/*.bin (letters, digits and . _ - * ? [ ] { } , / only)');
  }
  return value;
}

// git lfs track lists "    <pattern> (<file>)" under "Listing tracked patterns"
export function parseTracked(raw) {
  const patterns = [];
  let inTracked = false;
  for (const line of raw.split('\n')) {
    if (/^Listing tracked patterns/.test(line)) inTracked = true;
    else if (/^Listing /.test(line)) inTracked = false;
    else if (inTracked) {
      const match = /^\s+(.+?) \((.+)\)$/.exec(line);
      if (match) patterns.push({ pattern: match[1], source: match[2] });
    }
  }
  return patterns;
}

export function lfsRoutes({ run, out, exclusive }) {
  const ok = { ok: true };

  async function installed() {
    return (await run(['lfs', 'version'], { ok: [0, 1, 128], raw: true })).code === 0;
  }

  async function requireLfs() {
    if (!(await installed())) throw new HttpError(409, 'Git LFS is not installed on this computer');
  }

  return {
    'GET /api/lfs': async () => {
      if (!(await installed())) return { installed: false };
      const enabled = (await run(['config', '--get', 'filter.lfs.clean'], { ok: [0, 1] })).code === 0;
      const patterns = parseTracked((await run(['lfs', 'track'], { ok: [0, 1, 128] })).stdout);
      const files = (await run(['lfs', 'ls-files', '--name-only'], { ok: [0, 1, 2, 128] })).stdout.split('\n').filter(Boolean);
      return { installed: true, enabled, patterns, files: files.length, sample: files.slice(0, MAX_SAMPLE) };
    },

    // Sets up the filters and hooks in this repository only
    'POST /api/lfs/install': () =>
      exclusive(async () => {
        await requireLfs();
        await run(['lfs', 'install', '--local']);
        return ok;
      }),

    'POST /api/lfs/track': ({ body }) =>
      exclusive(async () => {
        await requireLfs();
        await run(['lfs', 'track', cleanPattern(body.pattern)]);
        return ok;
      }),

    'POST /api/lfs/untrack': ({ body }) =>
      exclusive(async () => {
        requireConfirm(body);
        await requireLfs();
        const pattern = cleanPattern(body.pattern);
        if (!parseTracked((await out(['lfs', 'track'])).toString()).some((p) => p.pattern === pattern)) throw new HttpError(404, 'That pattern is not tracked');
        await run(['lfs', 'untrack', pattern]);
        return ok;
      }),
  };
}
