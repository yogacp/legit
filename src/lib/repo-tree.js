// Builds a folder tree from the repository paths the server lists ("team/app", "BNB", "." for the root)
export function buildRepoTree(paths) {
  const root = { children: [] };
  for (const path of paths) {
    if (path === '.') {
      root.children.push({ type: 'repo', name: '.', path: '.', isRoot: true });
      continue;
    }
    const parts = path.split('/');
    let level = root;
    parts.forEach((name, i) => {
      const nodePath = parts.slice(0, i + 1).join('/');
      if (i === parts.length - 1) {
        level.children.push({ type: 'repo', name, path: nodePath });
        return;
      }
      let folder = level.children.find((c) => c.type === 'folder' && c.path === nodePath);
      if (!folder) {
        folder = { type: 'folder', name, path: nodePath, children: [] };
        level.children.push(folder);
      }
      level = folder;
    });
  }
  return root.children;
}

export function countRepos(node) {
  return node.type === 'repo' ? 1 : node.children.reduce((sum, child) => sum + countRepos(child), 0);
}

export function folderPaths(nodes) {
  return nodes.flatMap((n) => (n.type === 'folder' ? [n.path, ...folderPaths(n.children)] : []));
}

// The rows on screen: collapsed folders hide their children
export function visibleRows(nodes, collapsed, level = 1, parent = null) {
  return nodes.flatMap((node, i) => {
    const row = { node, level, parent, setsize: nodes.length, posinset: i + 1 };
    if (node.type !== 'folder' || collapsed.has(node.path)) return [row];
    return [row, ...visibleRows(node.children, collapsed, level + 1, node.path)];
  });
}

const STEP = { ArrowDown: 1, j: 1, ArrowUp: -1, k: -1 };

// What a key does on the focused row, following the WAI-ARIA tree pattern
export function treeKey(rows, index, key, collapsed) {
  const row = rows[index];
  if (!row) return null;
  const last = rows.length - 1;
  if (Object.hasOwn(STEP, key)) return { type: 'move', index: Math.min(Math.max(index + STEP[key], 0), last) };
  if (key === 'Home') return { type: 'move', index: 0 };
  if (key === 'End') return { type: 'move', index: last };
  const isFolder = row.node.type === 'folder';
  const isOpen = isFolder && !collapsed.has(row.node.path);
  if (key === 'ArrowRight' || key === 'l') {
    if (!isFolder) return null;
    return isOpen ? (row.node.children.length > 0 ? { type: 'move', index: index + 1 } : null) : { type: 'expand', path: row.node.path };
  }
  if (key === 'ArrowLeft' || key === 'h') {
    if (isOpen) return { type: 'collapse', path: row.node.path };
    const parent = rows.findIndex((r) => r.node.path === row.parent);
    return parent >= 0 ? { type: 'move', index: parent } : null;
  }
  if (key === 'Enter' || key === ' ') {
    if (!isFolder) return { type: 'open', path: row.node.path };
    return isOpen ? { type: 'collapse', path: row.node.path } : { type: 'expand', path: row.node.path };
  }
  return null;
}

export function ancestors(path) {
  const parts = path.split('/');
  return parts.slice(0, -1).map((_, i) => parts.slice(0, i + 1).join('/'));
}
