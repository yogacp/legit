import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { redact } from './git.js';
import { parseCloneUrl } from './clone.js';
import { cleanTemplate } from './settings.js';
import { HttpError, requireConfirm } from './validate.js';

const MODES = new Set(['none', 'default', 'custom']);
const REMOTE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const CREDENTIALS = /:\/\/[^/@\s]*@/;

export function repoSettingsRoutes({ repo, run, out, exclusive, protocols, settings }) {
  const ok = { ok: true };

  async function templatePath() {
    return resolve(repo, (await out(['rev-parse', '--git-path', 'legit/commit-template.txt'])).trim());
  }

  async function readCustom() {
    try {
      return readFileSync(await templatePath(), 'utf8');
    } catch {
      return '';
    }
  }

  async function readMode() {
    const res = await run(['config', '--local', '--get', 'legit.commitTemplateMode'], { ok: [0, 1] });
    const value = res.code === 0 ? res.stdout.trim() : '';
    return MODES.has(value) ? value : 'default';
  }

  async function requireRemote(name) {
    if (typeof name !== 'string' || !REMOTE_NAME.test(name)) throw new HttpError(400, 'Remote names use letters, digits, dots, dashes and underscores');
    const known = (await out(['remote'])).split('\n').filter(Boolean);
    return { name, exists: known.includes(name) };
  }

  const cleanUrl = (value) => parseCloneUrl(value, protocols).url;

  return {
    // The mode and custom text of this repository, the shared default, and the text to put in the message box
    'GET /api/repo-settings': async () => {
      const mode = await readMode();
      const custom = await readCustom();
      const shared = settings ? settings.get().commitTemplate : '';
      return { commitTemplate: { mode, custom, shared, effective: mode === 'none' ? '' : mode === 'custom' ? custom : shared } };
    },

    'POST /api/repo-settings/commit-template': ({ body }) =>
      exclusive(async () => {
        if (!MODES.has(body.mode)) throw new HttpError(400, 'mode must be none, default or custom');
        const custom = body.custom === undefined ? undefined : cleanTemplate(body.custom);
        if (custom !== undefined) {
          const path = await templatePath();
          mkdirSync(dirname(path), { recursive: true });
          writeFileSync(path, custom);
        }
        await run(['config', '--local', 'legit.commitTemplateMode', body.mode]);
        return ok;
      }),

    // Credentials already inside a configured address are masked, never sent to the page
    'GET /api/remote-config': async () => {
      const names = (await out(['remote'])).split('\n').filter(Boolean);
      const remotes = [];
      for (const name of names) {
        const url = (await out(['remote', 'get-url', name])).trim();
        const push = (await out(['remote', 'get-url', '--push', name])).trim();
        remotes.push({ name, url: redact(url), pushUrl: push === url ? null : redact(push), hasCredentials: CREDENTIALS.test(url) });
      }
      return { remotes };
    },

    'POST /api/remote-config/add': ({ body }) =>
      exclusive(async () => {
        const { name, exists } = await requireRemote(body.name);
        if (exists) throw new HttpError(409, `A remote named ${name} already exists`);
        await run(['remote', 'add', name, cleanUrl(body.url)]);
        return ok;
      }),

    'POST /api/remote-config/url': ({ body }) =>
      exclusive(async () => {
        const { name, exists } = await requireRemote(body.name);
        if (!exists) throw new HttpError(404, 'Remote not found');
        await run(['remote', 'set-url', name, cleanUrl(body.url)]);
        return ok;
      }),

    'POST /api/remote-config/remove': ({ body }) =>
      exclusive(async () => {
        requireConfirm(body);
        const { name, exists } = await requireRemote(body.name);
        if (!exists) throw new HttpError(404, 'Remote not found');
        await run(['remote', 'remove', name]);
        return ok;
      }),
  };
}
