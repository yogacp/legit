<script>
  import { tick } from 'svelte';
  import AiHookDialog from './AiHookDialog.svelte';
  import ContextMenu from './ContextMenu.svelte';
  import Icon from './Icon.svelte';
  import { openRepoWindow } from './lib/api.js';
  import { ancestors, buildRepoTree, countRepos, folderPaths, treeKey, visibleRows } from './lib/repo-tree.js';

  let { root, rootKey, repos, loaded, error = '', selected = $bindable(null), onopen, onrefresh } = $props();

  const storageKey = $derived(`legit-collapsed:${rootKey ?? root}`);
  // Name used before the rename to Legit
  const legacyKey = $derived(`lazygit-ui-collapsed:${rootKey ?? root}`);
  let collapsed = $state(new Set());
  let list = $state();
  let menu = $state(null);
  let hookRepo = $state(null);
  let windowError = $state('');

  // Collapsed folders are remembered per workspace; new folders start open
  $effect(() => {
    const key = storageKey;
    const legacy = legacyKey;
    try {
      collapsed = new Set(JSON.parse(localStorage.getItem(key) ?? localStorage.getItem(legacy) ?? '[]'));
    } catch {
      collapsed = new Set();
    }
  });

  function save(next) {
    collapsed = next;
    try {
      localStorage.setItem(storageKey, JSON.stringify([...next]));
    } catch {
      // Private windows can refuse storage; the tree still works for this visit
    }
  }

  const tree = $derived(buildRepoTree(repos));
  const rows = $derived(visibleRows(tree, collapsed));
  const allFolders = $derived(folderPaths(tree));
  const index = $derived(Math.max(0, rows.findIndex((r) => r.node.path === selected)));
  const label = (node) => (node.isRoot ? `${root} (workspace root)` : node.name);

  $effect(() => {
    if (rows.length > 0 && !rows.some((r) => r.node.path === selected)) selected = rows[0].node.path;
  });

  $effect(() => {
    if (rows.length === 0) return;
    document.getElementById(`repo-row-${index}`)?.scrollIntoView({ block: 'nearest' });
  });

  function toggle(path, open) {
    const next = new Set(collapsed);
    if (open) next.delete(path);
    else next.add(path);
    save(next);
  }

  export async function reveal(path) {
    const next = new Set(collapsed);
    for (const folder of ancestors(path)) next.delete(folder);
    save(next);
    selected = path;
    await tick();
    list?.focus();
  }

  function openInWindow(path) {
    windowError = openRepoWindow(path) ? '' : 'The browser blocked the new window. Allow pop-ups for this page, then try again.';
  }

  function showMenu(row, x, y) {
    if (row.node.type === 'folder') return;
    selected = row.node.path;
    menu = {
      x,
      y,
      label: `Actions for ${row.node.path}`,
      items: [
        { label: 'Open in a new tab', hint: 'Enter', onselect: () => onopen(row.node.path) },
        { label: 'Open in a new window', hint: 'Shift Enter', onselect: () => openInWindow(row.node.path) },
        { separator: true },
        { label: 'Record AI models…', onselect: () => (hookRepo = row.node.path) },
      ],
    };
  }

  function onRowMenu(event, row) {
    if (row.node.type === 'folder') return;
    event.preventDefault();
    list?.focus();
    showMenu(row, event.clientX, event.clientY);
  }

  function menuAtSelected() {
    const row = rows[index];
    const rect = document.getElementById(`repo-row-${index}`)?.getBoundingClientRect();
    if (row && rect) showMenu(row, rect.left + 24, rect.bottom);
  }

  function onkeydown(event) {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const row = rows[index];
    if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) {
      event.preventDefault();
      menuAtSelected();
      return;
    }
    if (event.key === 'Enter' && event.shiftKey && row?.node.type === 'repo') {
      event.preventDefault();
      openInWindow(row.node.path);
      return;
    }
    if (event.key === '*') {
      save(new Set());
      event.preventDefault();
      return;
    }
    const action = treeKey(rows, index, event.key, collapsed);
    if (!action) return;
    event.preventDefault();
    if (action.type === 'move') selected = rows[action.index].node.path;
    else if (action.type === 'expand') toggle(action.path, true);
    else if (action.type === 'collapse') toggle(action.path, false);
    else if (action.type === 'open') onopen(action.path);
  }

  const coarse = () => window.matchMedia?.('(pointer: coarse)').matches;

  function onRowClick(row) {
    selected = row.node.path;
    list?.focus();
    if (row.node.type === 'folder') toggle(row.node.path, collapsed.has(row.node.path));
    else if (coarse()) onopen(row.node.path);
  }
</script>

<section class="panel" aria-labelledby="repos-title">
  <header>
    <h2 id="repos-title">Repositories<span class="count">{repos.length}</span></h2>
    <div class="actions">
      <button class="icon-btn" type="button" disabled={allFolders.length === 0} onclick={() => save(new Set())} aria-label="Expand all folders" title="Expand all (*)">
        <Icon name="arrows-out" />
      </button>
      <button class="icon-btn" type="button" disabled={allFolders.length === 0} onclick={() => save(new Set(allFolders))} aria-label="Collapse all folders" title="Collapse all">
        <Icon name="arrows-in" />
      </button>
      <button class="icon-btn" type="button" onclick={onrefresh} aria-label="Refresh repository list" title="Refresh (r)">
        <Icon name="arrow-clockwise" />
      </button>
    </div>
  </header>
  {#if windowError}
    <p class="window-error" role="alert">{windowError}</p>
  {/if}
  <ul
    bind:this={list}
    id="list-repos"
    class="tree"
    role="tree"
    tabindex="0"
    aria-labelledby="repos-title"
    aria-activedescendant={rows.length > 0 ? `repo-row-${index}` : undefined}
    {onkeydown}
  >
    {#each rows as row, i (row.node.path)}
      {@const folder = row.node.type === 'folder'}
      {@const open = folder && !collapsed.has(row.node.path)}
      <!-- svelte-ignore a11y_click_events_have_key_events -->
      <li
        id="repo-row-{i}"
        class="row"
        class:sel={i === index}
        class:folder
        role="treeitem"
        aria-level={row.level}
        aria-setsize={row.setsize}
        aria-posinset={row.posinset}
        aria-selected={i === index}
        aria-expanded={folder ? open : undefined}
        style:--level={row.level - 1}
        onclick={() => onRowClick(row)}
        ondblclick={() => !folder && onopen(row.node.path)}
        oncontextmenu={(e) => onRowMenu(e, row)}
      >
        <span class="caret" aria-hidden="true">{#if folder}<Icon name={open ? 'caret-down' : 'caret-right'} size={14} />{/if}</span>
        <span class="glyph" aria-hidden="true"><Icon name={folder ? (open ? 'folder-open' : 'folder') : 'git-branch'} size={16} /></span>
        <span class="name" title={row.node.path}>{label(row.node)}</span>
        {#if folder}
          <span class="badge">{countRepos(row.node)}<span class="sr-only"> repositories</span></span>
        {:else}
          <button class="open-link" type="button" tabindex="-1" onclick={(e) => (e.stopPropagation(), onopen(row.node.path))}>Open</button>
        {/if}
      </li>
    {:else}
      <li class="empty" role="presentation">{!loaded ? 'Loading…' : error || `No repositories in ${root} yet. Clone one to start.`}</li>
    {/each}
  </ul>
</section>

{#if menu}
  <ContextMenu x={menu.x} y={menu.y} items={menu.items} label={menu.label} onclose={() => (menu = null)} />
{/if}

{#if hookRepo}
  <AiHookDialog repo={hookRepo} onclose={() => (hookRepo = null)} />
{/if}

<style>
  .panel {
    display: flex;
    flex-direction: column;
    min-height: 0;
    border: 1px solid var(--hairline);
    border-radius: var(--r-lg);
    background: var(--card);
    overflow: hidden;
    transition: border-color var(--ease);
  }
  .panel:focus-within {
    border-color: var(--ink);
  }
  header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    min-height: 40px;
    padding: 4px 8px 4px 16px;
    border-bottom: 1px solid var(--hairline);
  }
  h2 {
    display: flex;
    align-items: baseline;
    gap: 8px;
    color: var(--ink);
    font-size: 11px;
    font-weight: 600;
    letter-spacing: 0.88px;
    text-transform: uppercase;
  }
  .count {
    color: var(--muted);
    font: 400 12px var(--mono);
    letter-spacing: 0;
  }
  .actions {
    display: flex;
    gap: 2px;
  }
  .tree {
    flex: 1;
    min-height: 0;
    margin: 0;
    padding: 4px 0;
    overflow-y: auto;
    list-style: none;
    outline: none;
  }
  .row {
    position: relative;
    display: flex;
    align-items: center;
    gap: 6px;
    min-height: 32px;
    padding: 4px 12px 4px calc(10px + var(--level) * 22px);
    cursor: default;
    transition: background-color var(--ease);
  }
  .row:hover,
  .row.sel {
    background: var(--hairline-soft);
  }
  .panel:focus-within .row.sel {
    background: var(--hairline);
  }
  .tree:focus-visible .row.sel::before {
    content: '';
    position: absolute;
    inset: 0 auto 0 0;
    width: 3px;
    background: var(--ink);
  }
  .caret {
    display: inline-flex;
    flex: none;
    width: 14px;
    color: var(--muted);
  }
  .glyph {
    display: inline-flex;
    flex: none;
    color: var(--muted);
  }
  .folder .glyph {
    color: var(--body);
  }
  .name {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    color: var(--ink);
    font: 400 13px var(--mono);
    font-variant-ligatures: none;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .folder .name {
    font-weight: 500;
  }
  .badge {
    flex: none;
    color: var(--muted);
    font: 400 12px var(--mono);
    font-variant-numeric: tabular-nums;
  }
  .open-link {
    flex: none;
    padding: 2px 8px;
    border: 1px solid transparent;
    border-radius: var(--r-xs);
    background: transparent;
    color: var(--body);
    font-size: 12px;
    font-weight: 500;
    cursor: pointer;
    opacity: 0;
    transition: opacity var(--ease);
  }
  .row:hover .open-link,
  .row.sel .open-link {
    opacity: 1;
  }
  .open-link:hover {
    border-color: var(--hairline-strong);
    color: var(--ink);
  }
  .empty {
    padding: 12px 16px;
    color: var(--muted);
  }
  .window-error {
    padding: 8px 16px;
    border-bottom: 1px solid var(--hairline);
    color: var(--error-text);
    font-size: 13px;
  }
  @media (pointer: coarse), (max-width: 899px) {
    .row {
      min-height: 44px;
    }
    .open-link {
      display: none;
    }
  }
</style>
