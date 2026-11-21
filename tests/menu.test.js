import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { APP_ACTIONS, isMenuAction, MENU_ACTIONS } from '../src/lib/menu.js';

const rust = readFileSync(new URL('../src-tauri/src/main.rs', import.meta.url), 'utf8');

function rustActions() {
  const list = /const MENU_ACTIONS: &\[&str\] = &\[([^\]]*)\];/.exec(rust)?.[1] ?? '';
  return [...list.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
}

function rustMenuIds() {
  return [...rust.matchAll(/item\(\s*app,\s*"([^"]+)"/g)].map((m) => m[1]);
}

describe('menu actions', () => {
  it('are the same in the page and in the native menu', () => {
    expect([...rustActions()].sort()).toEqual([...MENU_ACTIONS].sort());
  });

  it('are named plainly and listed once', () => {
    expect(new Set(MENU_ACTIONS).size).toBe(MENU_ACTIONS.length);
    for (const action of MENU_ACTIONS) expect(action).toMatch(/^[a-z]+(-[a-z]+)*$/);
  });

  it('are the ids of the menu items the native menu builds', () => {
    const ids = rustMenuIds().filter((id) => id !== 'settings');
    expect([...new Set(ids)].sort()).toEqual([...MENU_ACTIONS].sort());
  });

  it('are accepted by the page only from the list, and every app action is on it', () => {
    for (const action of MENU_ACTIONS) expect(isMenuAction(action)).toBe(true);
    for (const value of ['', 'settings', 'NEW', 'new ', undefined, null, 5, {}, ['new']]) expect(isMenuAction(value)).toBe(false);
    for (const action of APP_ACTIONS) expect(MENU_ACTIONS).toContain(action);
  });
});
