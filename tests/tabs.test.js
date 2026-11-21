import { describe, expect, it } from 'vitest';
import { closeTab, openTab, parseRecent, parseTabs, neighbourTab, pickerSections, pushRecent, RECENT_LIMIT, repoLabel, tabAt, updateTab } from '../src/lib/tabs.js';

const tab = (repo, extra = {}) => ({ repo, mode: 'working', draft: '', ...extra });
const names = (state) => state.tabs.map((t) => t.repo);

describe('tabs', () => {
  it('opens a new tab at the end, or switches to the tab a repository already has', () => {
    let state = { tabs: [], active: null };
    state = openTab(state, 'shop');
    state = openTab(state, 'team/api');
    expect(state).toEqual({ tabs: [tab('shop'), tab('team/api')], active: 'team/api' });
    const again = openTab(updateTab(state, 'shop', { draft: 'wip' }), 'shop');
    expect(names(again)).toEqual(['shop', 'team/api']);
    expect(again.active).toBe('shop');
    expect(again.tabs[0].draft).toBe('wip');
  });

  it('closes the active tab towards the right neighbour, then the left one, then to no tab', () => {
    const state = { tabs: [tab('a'), tab('b'), tab('c')], active: 'b' };
    expect(closeTab(state, 'b')).toMatchObject({ active: 'c' });
    expect(closeTab({ ...state, active: 'c' }, 'c')).toMatchObject({ active: 'b' });
    expect(closeTab({ tabs: [tab('a')], active: 'a' }, 'a')).toEqual({ tabs: [], active: null });
  });

  it('keeps the active tab when another one closes, and ignores an unknown tab', () => {
    const state = { tabs: [tab('a'), tab('b')], active: 'a' };
    expect(closeTab(state, 'b')).toEqual({ tabs: [tab('a')], active: 'a' });
    expect(closeTab(state, 'zzz')).toBe(state);
  });

  it('finds a tab by its 1-based number', () => {
    const state = { tabs: [tab('a'), tab('b')], active: 'a' };
    expect(tabAt(state, 1)).toBe('a');
    expect(tabAt(state, 2)).toBe('b');
    expect(tabAt(state, 3)).toBeNull();
  });

  it('restores saved tabs, dropping broken entries, duplicates and an unknown active tab', () => {
    const raw = JSON.stringify({
      tabs: [{ repo: 'a', mode: 'history', draft: 'x' }, { repo: 'a' }, { repo: '' }, null, { repo: 'b', mode: 'weird', draft: 5 }],
      active: 'gone',
    });
    expect(parseTabs(raw)).toEqual({ tabs: [tab('a', { mode: 'history', draft: 'x' }), tab('b')], active: null });
    for (const broken of [null, '', '{nope', '42', '{"tabs":"x"}']) expect(parseTabs(broken)).toEqual({ tabs: [], active: null });
  });
});

describe('recent repositories', () => {
  it('puts the latest first without duplicates and keeps at most the limit', () => {
    let recent = [];
    for (const r of ['a', 'b', 'a', 'c']) recent = pushRecent(recent, r);
    expect(recent).toEqual(['c', 'a', 'b']);
    for (let i = 0; i < 20; i += 1) recent = pushRecent(recent, `r${i}`);
    expect(recent).toHaveLength(RECENT_LIMIT);
    expect(recent[0]).toBe('r19');
  });

  it('restores a saved list defensively', () => {
    expect(parseRecent('["a","a",3,"",null,"b"]')).toEqual(['a', 'b']);
    expect(parseRecent('{"x":1}')).toEqual([]);
    expect(parseRecent(null)).toEqual([]);
  });
});

describe('pickerSections', () => {
  const repos = ['team/web', 'shop', 'team/api', '.', 'tools/cli', 'blog'];

  it('lists workspace-level repositories first, then one group per top folder, sorted', () => {
    expect(pickerSections(repos, []).groups).toEqual([
      { folder: null, repos: ['.', 'blog', 'shop'] },
      { folder: 'team', repos: ['team/api', 'team/web'] },
      { folder: 'tools', repos: ['tools/cli'] },
    ]);
  });

  it('keeps recent repositories that still exist, in recent order', () => {
    expect(pickerSections(repos, ['team/api', 'deleted', 'shop']).recent).toEqual(['team/api', 'shop']);
  });

  it('filters both sections case-insensitively and drops empty groups', () => {
    const { recent, groups } = pickerSections(repos, ['shop', 'team/api'], '  API ');
    expect(recent).toEqual(['team/api']);
    expect(groups).toEqual([{ folder: 'team', repos: ['team/api'] }]);
    expect(pickerSections(repos, ['shop'], 'nothing')).toEqual({ recent: [], groups: [] });
  });
});

describe('repoLabel', () => {
  it('shows the workspace name for the root, the folder name for an absolute worktree path, and relative names as they are', () => {
    expect(repoLabel('.', 'work')).toBe('work');
    expect(repoLabel('team/shop', 'work')).toBe('team/shop');
    expect(repoLabel('/Users/me/trees/shop-feat', 'work')).toBe('shop-feat');
    expect(repoLabel('D:\\trees\\shop-fix', 'work')).toBe('shop-fix');
  });

  it('keeps the Worktrees view of a stored tab', () => {
    const state = parseTabs(JSON.stringify({ tabs: [{ repo: 'a', mode: 'worktrees' }, { repo: 'b', mode: 'other' }], active: 'a' }));
    expect(state.tabs.map((t) => t.mode)).toEqual(['worktrees', 'working']);
  });
});

describe('neighbourTab', () => {
  const state = (active) => ({ tabs: [{ repo: 'a' }, { repo: 'b' }, { repo: 'c' }], active });

  it('moves to the next or previous tab and wraps around', () => {
    expect(neighbourTab(state('a'), 1)).toBe('b');
    expect(neighbourTab(state('c'), 1)).toBe('a');
    expect(neighbourTab(state('a'), -1)).toBe('c');
    expect(neighbourTab(state('b'), -1)).toBe('a');
  });

  it('starts from the ends when no tab is active and does nothing without tabs', () => {
    expect(neighbourTab(state(null), 1)).toBe('a');
    expect(neighbourTab(state(null), -1)).toBe('c');
    expect(neighbourTab({ tabs: [], active: null }, 1)).toBe(null);
    expect(neighbourTab({ tabs: [{ repo: 'only' }], active: 'only' }, 1)).toBe('only');
  });
});
