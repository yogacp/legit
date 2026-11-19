import { describe, expect, it } from 'vitest';
import { ancestors, buildRepoTree, countRepos, folderPaths, treeKey, visibleRows } from '../src/lib/repo-tree.js';

const PATHS = [
  'ATOM/eiger-atom-mobile-app',
  'BNB',
  'bruno/api-doc-inbound-putaway-b2c',
  'bruno/api-doc-wms-blind-counting',
  'CARE',
  'MyProjects/agenttrail',
  'MyProjects/lazygit-ui',
  'SDKs/flutter',
];

const names = (rows) => rows.map((r) => `${'  '.repeat(r.level - 1)}${r.node.name}`);

describe('buildRepoTree', () => {
  it('groups repositories under their parent folders, keeping the server order', () => {
    const tree = buildRepoTree(PATHS);
    expect(tree.map((n) => `${n.type}:${n.name}`)).toEqual([
      'folder:ATOM',
      'repo:BNB',
      'folder:bruno',
      'repo:CARE',
      'folder:MyProjects',
      'folder:SDKs',
    ]);
    const bruno = tree[2];
    expect(bruno.children.map((c) => c.path)).toEqual(['bruno/api-doc-inbound-putaway-b2c', 'bruno/api-doc-wms-blind-counting']);
    expect(countRepos(bruno)).toBe(2);
    expect(folderPaths(tree)).toEqual(['ATOM', 'bruno', 'MyProjects', 'SDKs']);
  });

  it('keeps the workspace root as a repository and handles deeper paths', () => {
    const tree = buildRepoTree(['.', 'a/b/c']);
    expect(tree[0]).toMatchObject({ type: 'repo', path: '.', isRoot: true });
    expect(folderPaths(tree)).toEqual(['a', 'a/b']);
    expect(tree[1].children[0].children[0]).toMatchObject({ type: 'repo', name: 'c', path: 'a/b/c' });
  });

  it('returns nothing for no repositories', () => {
    expect(buildRepoTree([])).toEqual([]);
  });
});

describe('visibleRows', () => {
  const tree = buildRepoTree(PATHS);

  it('shows every row when nothing is collapsed, with levels and positions', () => {
    const rows = visibleRows(tree, new Set());
    expect(names(rows)).toEqual([
      'ATOM',
      '  eiger-atom-mobile-app',
      'BNB',
      'bruno',
      '  api-doc-inbound-putaway-b2c',
      '  api-doc-wms-blind-counting',
      'CARE',
      'MyProjects',
      '  agenttrail',
      '  lazygit-ui',
      'SDKs',
      '  flutter',
    ]);
    expect(rows[4]).toMatchObject({ level: 2, parent: 'bruno', setsize: 2, posinset: 1 });
    expect(rows[0]).toMatchObject({ level: 1, parent: null, setsize: 6, posinset: 1 });
  });

  it('hides the children of collapsed folders', () => {
    const rows = visibleRows(tree, new Set(['bruno', 'MyProjects']));
    expect(names(rows)).toEqual(['ATOM', '  eiger-atom-mobile-app', 'BNB', 'bruno', 'CARE', 'MyProjects', 'SDKs', '  flutter']);
  });
});

describe('treeKey', () => {
  const tree = buildRepoTree(PATHS);
  const open = new Set();
  const rows = visibleRows(tree, open);
  const at = (name) => rows.findIndex((r) => r.node.name === name);

  it('moves up and down within the visible rows and to the ends', () => {
    expect(treeKey(rows, 0, 'ArrowDown', open)).toEqual({ type: 'move', index: 1 });
    expect(treeKey(rows, 0, 'k', open)).toEqual({ type: 'move', index: 0 });
    expect(treeKey(rows, 3, 'End', open)).toEqual({ type: 'move', index: rows.length - 1 });
    expect(treeKey(rows, 3, 'Home', open)).toEqual({ type: 'move', index: 0 });
  });

  it('collapses an open folder with Left, and moves from a child to its parent', () => {
    expect(treeKey(rows, at('bruno'), 'ArrowLeft', open)).toEqual({ type: 'collapse', path: 'bruno' });
    expect(treeKey(rows, at('api-doc-wms-blind-counting'), 'ArrowLeft', open)).toEqual({ type: 'move', index: at('bruno') });
    expect(treeKey(rows, at('BNB'), 'ArrowLeft', open)).toBeNull();
  });

  it('expands a closed folder with Right, then moves into it', () => {
    const closed = new Set(['bruno']);
    const shut = visibleRows(tree, closed);
    const bruno = shut.findIndex((r) => r.node.name === 'bruno');
    expect(treeKey(shut, bruno, 'ArrowRight', closed)).toEqual({ type: 'expand', path: 'bruno' });
    expect(treeKey(rows, at('bruno'), 'ArrowRight', open)).toEqual({ type: 'move', index: at('bruno') + 1 });
    expect(treeKey(rows, at('BNB'), 'ArrowRight', open)).toBeNull();
  });

  it('opens a repository with Enter or Space, and toggles a folder', () => {
    expect(treeKey(rows, at('flutter'), 'Enter', open)).toEqual({ type: 'open', path: 'SDKs/flutter' });
    expect(treeKey(rows, at('CARE'), ' ', open)).toEqual({ type: 'open', path: 'CARE' });
    expect(treeKey(rows, at('SDKs'), 'Enter', open)).toEqual({ type: 'collapse', path: 'SDKs' });
    expect(treeKey(rows, at('SDKs'), 'Enter', new Set(['SDKs']))).toEqual({ type: 'expand', path: 'SDKs' });
  });

  it('ignores other keys', () => {
    expect(treeKey(rows, 0, 'x', open)).toBeNull();
  });
});

describe('ancestors', () => {
  it('lists the folders above a path', () => {
    expect(ancestors('team/sub/app')).toEqual(['team', 'team/sub']);
    expect(ancestors('app')).toEqual([]);
  });
});
