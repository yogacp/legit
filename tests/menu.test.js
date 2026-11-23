import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { APP_ACTIONS, isMenuAction, MENU_ACTIONS, RECENT_ACTIONS, REPO_ACTIONS, TOGGLES } from '../src/lib/menu.js';
import { DEFAULT_VIEW_PREFS, parseViewPrefs } from '../src/lib/view-prefs.js';

const rust = readFileSync(new URL('../src-tauri/src/menu.rs', import.meta.url), 'utf8');

function rustActions() {
  const list = /const MENU_ACTIONS: &\[&str\] = &\[([^\]]*)\];/.exec(rust)?.[1] ?? '';
  return [...list.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
}

function rustMenuIds() {
  return [...rust.matchAll(/bar\.item\(\s*"([^"]+)"/g)].map((m) => m[1]);
}

describe('menu actions', () => {
  it('are the same in the page and in the native menu', () => {
    expect([...rustActions()].sort()).toEqual([...MENU_ACTIONS].sort());
  });

  it('are named plainly and listed once', () => {
    expect(new Set(MENU_ACTIONS).size).toBe(MENU_ACTIONS.length);
    for (const action of MENU_ACTIONS) expect(action).toMatch(/^[a-z]+(-[a-z0-9]+)*$/);
  });

  it('are the ids of the menu items the native menu builds', () => {
    // The recent repositories are items the menu creates while it runs, from the list the page sends
    const dynamic = new Set([...RECENT_ACTIONS, 'clear-recent']);
    const ids = rustMenuIds().filter((id) => id !== 'settings');
    expect([...new Set(ids)].sort()).toEqual(MENU_ACTIONS.filter((a) => !dynamic.has(a)).sort());
  });

  it('are accepted by the page only from the list, and every app action is on it', () => {
    for (const action of MENU_ACTIONS) expect(isMenuAction(action)).toBe(true);
    for (const value of ['', 'settings', 'NEW', 'new ', undefined, null, 5, {}, ['new']]) expect(isMenuAction(value)).toBe(false);
    for (const action of APP_ACTIONS) expect(MENU_ACTIONS).toContain(action);
  });
});

describe('who handles each action', () => {
  it('splits every action between the app shell and the repository, once', () => {
    expect([...APP_ACTIONS, ...REPO_ACTIONS].sort()).toEqual([...MENU_ACTIONS].sort());
    for (const action of APP_ACTIONS) expect(REPO_ACTIONS.has(action)).toBe(false);
    expect([...REPO_ACTIONS].sort()).toEqual(
      ['add-remote', 'add-submodule', 'add-subtree', 'git-lfs', 'git-flow', 'archive', 'branch', 'checkout', 'commit', 'fetch', 'merge', 'pull', 'pull-request', 'push', 'rebase', 'refresh', 'repo-settings', 'stash', 'tag', 'view-history', 'view-remote', 'view-working', 'view-worktrees', 'show-folder', 'open-terminal', 'create-patch', 'blame', 'apply-patch', 'stage', 'unstage', 'untrack', 'ignore', 'reset', 'continue', 'abort', 'resolve-ours', 'resolve-theirs'].sort(),
    );
  });

  it('flips only stored view choices that exist', () => {
    for (const [action, pref] of Object.entries(TOGGLES)) {
      expect(APP_ACTIONS.has(action)).toBe(true);
      expect(Object.hasOwn(DEFAULT_VIEW_PREFS, pref)).toBe(true);
    }
  });
});

describe('parseViewPrefs', () => {
  it('keeps known booleans and falls back for everything else', () => {
    expect(parseViewPrefs(null)).toEqual(DEFAULT_VIEW_PREFS);
    expect(parseViewPrefs('not json')).toEqual(DEFAULT_VIEW_PREFS);
    expect(parseViewPrefs('[]')).toEqual(DEFAULT_VIEW_PREFS);
    expect(parseViewPrefs(JSON.stringify({ tabBar: false, sidebar: 'no', extra: true }))).toEqual({ ...DEFAULT_VIEW_PREFS, tabBar: false });
    expect(Object.keys(parseViewPrefs(JSON.stringify({ evil: 1 })))).toEqual(Object.keys(DEFAULT_VIEW_PREFS));
  });
});
