import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { PROJECT_PAGE } from '../server/open.js';
import { makeRoot, startServer } from './helpers.js';

const GITHUB = 'https://github.com/yogacp/legit';
const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

describe('About: the GitHub link', () => {
  const settings = read('src/SettingsPage.svelte');

  it('is the exact repository URL in the page and on the server', () => {
    expect(/const PROJECT_URL = '([^']+)'/.exec(settings)?.[1]).toBe(GITHUB);
    expect(PROJECT_PAGE).toBe(GITHUB);
  });

  it('is opened for the desktop app through the route the server serves', () => {
    expect(read('src/lib/api.js')).toContain("openProjectPage: () => post('/api/about/open-project')");
    expect(read('server/app.js')).toContain('...projectRoutes({ opener })');
  });

  it('is a visible link in the About section that opens in a new tab without an opener', () => {
    const about = settings.slice(settings.indexOf('aria-labelledby="settings-about"'));
    expect(about).toMatch(/<a href=\{PROJECT_URL\} target="_blank" rel="noopener noreferrer"[^>]*>View on GitHub/);
  });

  it('is what the desktop About menu item shows, with focus on About and not on the title', () => {
    expect(read('src/App.svelte')).toContain("else if (action === 'about') openSettings('about');");
    expect(settings).toContain("if (section !== 'about' || !aboutSection) return;");
    expect(settings).toContain("aboutHeading.focus({ preventScroll: true });");
    expect(settings).toContain("if (section !== 'about') heading?.focus();");
    expect(settings).toContain('bind:this={aboutSection}');
  });
});

describe('footer and bundle metadata', () => {
  it('shows the app name and version only, with no copyright in the UI', () => {
    const app = read('src/App.svelte');
    expect(app).not.toMatch(/copyright|eigerindo/i);
    expect(app).toContain('<footer class="app-footer">Legit {meta.version}</footer>');
  });

  it('has no copyright field in the bundle config', () => {
    expect(JSON.parse(read('src-tauri/tauri.conf.json')).bundle).not.toHaveProperty('copyright');
  });
});

describe('POST /api/about/open-project', () => {
  let server;
  let opened;

  afterEach(async () => {
    await server?.close();
    server = undefined;
  });

  async function start(options = {}) {
    opened = [];
    server = await startServer(null, {
      root: makeRoot(),
      repoName: null,
      canOpen: true,
      opener: async (kind, target) => opened.push([kind, target]),
      ...options,
    });
    return server;
  }

  it('opens the repository page, whatever the request body says', async () => {
    await start();
    const res = await server.post('/api/about/open-project', { url: 'https://evil.example', target: 'file:///etc/passwd' });
    expect(res.status).toBe(200);
    expect(opened).toEqual([['url', GITHUB]]);
  });

  it('requires the token like every other route', async () => {
    await start();
    expect((await server.call('POST', '/api/about/open-project', { body: {}, token: null })).status).toBe(401);
    expect(opened).toEqual([]);
  });

  it('is refused when the server does not run on the user computer', async () => {
    await start({ canOpen: false, opener: null });
    expect((await server.post('/api/about/open-project', {})).status).toBe(403);
  });
});
