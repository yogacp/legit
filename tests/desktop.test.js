import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { cleanMenuState, isDesktop, MENU_STATE_KEYS } from '../src/lib/desktop.js';

const rust = readFileSync(new URL('../src-tauri/src/menu.rs', import.meta.url), 'utf8');
const camel = (name) => name.replace(/_([a-z])/g, (_, c) => c.toUpperCase());

describe('menu state', () => {
  it('has the same fields in the page and in the app', () => {
    const body = /pub struct MenuState \{([^}]*)\}/.exec(rust)?.[1] ?? '';
    const fields = [...body.matchAll(/pub (\w+):/g)].map((m) => camel(m[1]));
    expect([...fields].sort()).toEqual([...MENU_STATE_KEYS].sort());
    expect(Object.keys(cleanMenuState({})).sort()).toEqual([...MENU_STATE_KEYS].sort());
  });

  it('sends only booleans, a bounded tab count and short names', () => {
    expect(cleanMenuState({})).toEqual({
      repoOpen: false, working: false, tabs: 0, operation: false, worktrees: false, canOpen: false, hasRemote: false,
      commit: false, file: false, tracked: false, untracked: false, conflict: false, blame: false, recent: [],
    });
    const state = cleanMenuState({ repoOpen: 'yes', working: true, tabs: 9999, extra: 1, recent: ['a', '', 5, 'b'.repeat(200), ...'cdefghijkl'] });
    expect(state.repoOpen).toBe(false);
    expect(state.working).toBe(true);
    expect(state.tabs).toBe(255);
    expect(state.recent).toHaveLength(8);
    expect(state.recent[1]).toHaveLength(80);
    expect(Object.hasOwn(state, 'extra')).toBe(false);
    expect(cleanMenuState({ tabs: -4 }).tabs).toBe(0);
    expect(cleanMenuState({ tabs: 1.5 }).tabs).toBe(0);
    expect(cleanMenuState(undefined)).toEqual(cleanMenuState({}));
  });

  it('is only available inside the desktop app', () => {
    expect(isDesktop()).toBe(false);
  });
});
