<script>
  import { onMount, tick } from 'svelte';
  import ContextMenu from './ContextMenu.svelte';
  import Dialog from './Dialog.svelte';
  import Icon from './Icon.svelte';
  import { errorText } from './lib/api.js';

  let { repoApi, onopentab, onopenwindow, onclosetab, onadd, onnotice, onchanged, onunauthorized } = $props();

  let worktrees = $state([]);
  let loading = $state(true);
  let loadError = $state('');
  let busy = $state(false);
  let menu = $state(null);
  let dialog = $state(null);
  let dialogField = $state();

  const prunable = $derived(worktrees.filter((w) => w.prunable !== null));
  const folderOf = (w) => w.path.split(/[\\/]/).filter(Boolean).pop() ?? w.path;
  const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

  function branchText(w) {
    if (w.branch) return w.branch;
    if (w.bare) return 'bare';
    return w.head ? `detached at ${w.head.slice(0, 7)}` : 'detached';
  }

  function changesText(w) {
    if (w.missing) return 'Folder missing';
    if (w.changes === null) return '—';
    return w.changes === 0 ? 'Clean' : plural(w.changes, 'change');
  }

  export async function refresh() {
    try {
      worktrees = (await repoApi.worktrees(true)).worktrees;
      loadError = '';
    } catch (error) {
      if (error.status === 401) onunauthorized?.();
      else loadError = errorText(error);
    } finally {
      loading = false;
    }
  }

  async function act(work, success) {
    if (busy) return;
    busy = true;
    try {
      await work();
      onnotice('ok', success);
    } catch (error) {
      onnotice('error', errorText(error));
    } finally {
      busy = false;
      await refresh();
      onchanged?.();
    }
  }

  function openWindow(w) {
    const problem = onopenwindow(w.name);
    if (problem) onnotice('error', problem);
  }

  async function showDialog(next) {
    dialog = next;
    await tick();
    dialogField?.focus();
  }

  function menuItems(w) {
    const folder = folderOf(w);
    return [
      { label: 'Open in a new tab', disabled: w.missing || w.current, reason: w.current ? 'This worktree is open in this tab' : 'The folder is missing', onselect: () => onopentab(w.name) },
      { label: 'Open in a new window', disabled: w.missing, reason: 'The folder is missing', onselect: () => openWindow(w) },
      { separator: true },
      w.locked === null
        ? {
            label: 'Lock…',
            disabled: w.main,
            reason: 'The main worktree cannot be locked',
            onselect: () => showDialog({ kind: 'lock', worktree: w, value: '', error: '' }),
          }
        : { label: 'Unlock', onselect: () => act(() => repoApi.unlockWorktree(w.path), `Unlocked ${folder}`) },
      {
        label: 'Remove…',
        danger: true,
        disabled: w.main || w.current || w.locked !== null,
        reason: w.main ? 'The main worktree cannot be removed' : w.current ? 'Open another worktree to remove this one' : 'Unlock it first',
        onselect: () => (dialog = { kind: 'remove', worktree: w, value: '', error: '' }),
      },
    ];
  }

  function openMenu(event, w) {
    const rect = event.currentTarget.getBoundingClientRect();
    menu = { x: rect.right - 240, y: rect.bottom + 4, items: menuItems(w), label: `Actions for ${folderOf(w)}` };
  }

  // A worktree with uncommitted changes needs a second, typed confirmation before git deletes them
  async function remove(event) {
    event?.preventDefault();
    if (busy || !dialog) return;
    const { worktree: w, kind, value } = dialog;
    if (kind === 'force' && value.trim() !== folderOf(w)) return;
    busy = true;
    try {
      await repoApi.removeWorktree(w.path, kind === 'force' ? value.trim() : undefined);
      dialog = null;
      if (w.name) onclosetab?.(w.name);
      onnotice('ok', `Removed ${folderOf(w)}`);
    } catch (error) {
      if (error.details?.code === 'dirty') {
        await showDialog({ ...dialog, kind: 'force', value: '', error: '' });
      } else {
        dialog = { ...dialog, error: errorText(error) };
      }
    } finally {
      busy = false;
      await refresh();
      onchanged?.();
    }
  }

  function lock(event) {
    event.preventDefault();
    const { worktree: w, value } = dialog;
    dialog = null;
    act(() => repoApi.lockWorktree(w.path, value.trim()), `Locked ${folderOf(w)}`);
  }

  function prune() {
    dialog = null;
    const names = prunable.map((w) => w.name).filter(Boolean);
    act(async () => {
      await repoApi.pruneWorktrees();
      for (const name of names) onclosetab?.(name);
    }, `Cleaned up ${plural(prunable.length, 'missing worktree')}`);
  }

  onMount(refresh);
</script>

<section class="worktrees" id="main" aria-labelledby="worktrees-title">
  <div class="card">
    <header class="toolbar">
      <h2 id="worktrees-title" class="label" tabindex="-1">Worktrees <span class="count">{worktrees.length}</span></h2>
      <div class="tools">
        {#if prunable.length > 0}
          <button class="btn" type="button" disabled={busy} onclick={() => (dialog = { kind: 'prune' })}>Clean up {prunable.length} missing…</button>
        {/if}
        <button class="btn" type="button" disabled={busy} onclick={onadd}><Icon name="plus" size={16} />Add worktree</button>
      </div>
    </header>

    {#if loading}
      <p class="state">Loading worktrees…</p>
    {:else if loadError}
      <p class="state error" role="alert">{loadError}</p>
    {:else}
      <div class="scroll">
        <table>
          <thead>
            <tr>
              <th scope="col">Folder</th>
              <th scope="col">Branch</th>
              <th scope="col">Changes</th>
              <th scope="col"><span class="sr-only">Actions</span></th>
            </tr>
          </thead>
          <tbody>
            {#each worktrees as w (w.path)}
              <tr class:current={w.current} class:missing={w.missing}>
                <td class="c-folder">
                  <span class="folder-line">
                    <span class="folder">{folderOf(w)}</span>
                    {#if w.main}<span class="tag">main worktree</span>{/if}
                    {#if w.current}<span class="tag strong">this tab</span>{/if}
                    {#if w.locked !== null}<span class="tag" title={w.locked || 'Locked'}>locked</span>{/if}
                  </span>
                  <span class="path" title={w.path}>{w.path}</span>
                  {#if w.locked}<span class="reason">Locked: {w.locked}</span>{/if}
                </td>
                <td class="c-branch"><code>{branchText(w)}</code></td>
                <td class="c-changes" class:dirty={w.changes > 0} class:warn={w.missing}>
                  {#if w.missing}<Icon name="warning" size={14} />{/if}{changesText(w)}
                </td>
                <td class="c-actions">
                  {#if !w.current && !w.missing}
                    <button class="btn small" type="button" onclick={() => onopentab(w.name)} aria-label="Open {folderOf(w)} in a new tab">Open</button>
                  {/if}
                  <button
                    class="icon-btn"
                    type="button"
                    aria-haspopup="menu"
                    aria-label="More actions for {folderOf(w)}"
                    title="More actions"
                    disabled={busy}
                    onclick={(e) => openMenu(e, w)}
                  >
                    <Icon name="dots-three" />
                  </button>
                </td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
      <p class="foot">
        Each worktree is a separate folder with its own branch checked out, sharing this repository's history. A branch can be checked out in only
        one worktree at a time.
      </p>
    {/if}
  </div>
</section>

{#if menu}
  <ContextMenu x={menu.x} y={menu.y} items={menu.items} label={menu.label} onclose={() => (menu = null)} />
{/if}

{#if dialog?.kind === 'remove' || dialog?.kind === 'force'}
  {@const folder = folderOf(dialog.worktree)}
  <Dialog title={dialog.kind === 'force' ? `Delete the changes in ${folder}?` : `Remove ${folder}?`} onclose={() => (dialog = null)}>
    <form onsubmit={remove}>
      {#if dialog.kind === 'force'}
        <p class="dialog-text">
          {folder} has uncommitted changes. Removing it deletes them from disk, and this cannot be undone. The branch
          {#if dialog.worktree.branch}<code>{dialog.worktree.branch}</code>{/if} and its commits stay.
        </p>
        <label class="field-label" for="force-name">Type <code>{folder}</code> to confirm</label>
        <input
          id="force-name"
          class="field confirm-field"
          type="text"
          bind:this={dialogField}
          bind:value={dialog.value}
          autocomplete="off"
          autocapitalize="off"
          spellcheck="false"
        />
      {:else}
        <p class="dialog-text">
          The folder <code>{dialog.worktree.path}</code> is deleted. The branch
          {#if dialog.worktree.branch}<code>{dialog.worktree.branch}</code>{/if} and its commits stay in the repository.
        </p>
      {/if}
      {#if dialog.error}<p class="field-error dialog-error" role="alert">{dialog.error}</p>{/if}
      <div class="dialog-actions">
        <button class="btn" type="button" onclick={() => (dialog = null)}>Cancel</button>
        <button class="btn danger" type="submit" disabled={busy || (dialog.kind === 'force' && dialog.value.trim() !== folder)} aria-busy={busy}>
          {dialog.kind === 'force' ? 'Delete changes and remove' : 'Remove worktree'}
        </button>
      </div>
    </form>
  </Dialog>
{:else if dialog?.kind === 'lock'}
  <Dialog title="Lock {folderOf(dialog.worktree)}?" onclose={() => (dialog = null)}>
    <form onsubmit={lock}>
      <p class="dialog-text">A locked worktree is kept when git cleans up missing worktrees, for example while it lives on a removable disk.</p>
      <label class="field-label" for="lock-reason">Reason (optional)</label>
      <input
        id="lock-reason"
        class="field confirm-field"
        type="text"
        maxlength="200"
        placeholder="On the external disk"
        bind:this={dialogField}
        bind:value={dialog.value}
        autocomplete="off"
      />
      <div class="dialog-actions">
        <button class="btn" type="button" onclick={() => (dialog = null)}>Cancel</button>
        <button class="btn primary" type="submit">Lock worktree</button>
      </div>
    </form>
  </Dialog>
{:else if dialog?.kind === 'prune'}
  <Dialog title="Clean up missing worktrees?" onclose={() => (dialog = null)}>
    <p class="dialog-text">Git forgets these worktrees, whose folders no longer exist. Their branches and commits stay.</p>
    <ul class="prune-list">
      {#each prunable as w (w.path)}<li><code>{w.path}</code></li>{/each}
    </ul>
    <div class="dialog-actions">
      <button class="btn" type="button" onclick={() => (dialog = null)}>Cancel</button>
      <button class="btn primary" type="button" onclick={prune}>Clean up</button>
    </div>
  </Dialog>
{/if}

<style>
  .worktrees {
    min-height: 0;
    min-width: 0;
    padding: 12px;
  }
  .card {
    display: flex;
    flex-direction: column;
    max-height: 100%;
    border: 1px solid var(--hairline);
    border-radius: var(--r-lg);
    background: var(--card);
    overflow: hidden;
  }
  .toolbar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 8px 16px;
    min-height: 52px;
    padding: 6px 12px 6px 16px;
    border-bottom: 1px solid var(--hairline);
  }
  .label {
    color: var(--ink);
    font-size: 11px;
    font-weight: 600;
    letter-spacing: 0.88px;
    text-transform: uppercase;
    outline: none;
  }
  .count {
    color: var(--muted);
    font: 400 12px var(--mono);
    letter-spacing: 0;
  }
  .tools {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }
  .tools .btn {
    height: 34px;
    padding: 0 12px;
    font-size: 13px;
  }
  .state {
    padding: 16px;
    color: var(--muted);
  }
  .state.error {
    color: var(--error-text);
  }
  .scroll {
    min-height: 0;
    overflow: auto;
  }
  table {
    width: 100%;
    border-collapse: collapse;
  }
  th {
    padding: 6px 12px;
    border-bottom: 1px solid var(--hairline-soft);
    color: var(--muted);
    font-size: 11px;
    font-weight: 600;
    letter-spacing: 0.88px;
    text-align: left;
    text-transform: uppercase;
  }
  th:first-child,
  td:first-child {
    padding-left: 16px;
  }
  td {
    padding: 10px 12px;
    border-bottom: 1px solid var(--hairline-soft);
    vertical-align: middle;
  }
  tbody tr:last-child td {
    border-bottom: 0;
  }
  tr.current {
    background: var(--canvas-soft);
  }
  .c-folder {
    min-width: 0;
  }
  .folder-line {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
  }
  .folder {
    color: var(--ink);
    font: 500 13px var(--mono);
    font-variant-ligatures: none;
    overflow-wrap: anywhere;
  }
  tr.missing .folder {
    color: var(--muted);
  }
  .path,
  .reason {
    display: block;
    margin-top: 2px;
    color: var(--muted);
    font: 400 12px var(--mono);
    font-variant-ligatures: none;
    overflow-wrap: anywhere;
  }
  .reason {
    font-family: var(--sans);
  }
  .tag {
    padding: 0 6px;
    border: 1px solid var(--hairline-strong);
    border-radius: var(--r-xs);
    color: var(--body);
    font: 400 11px/18px var(--sans);
  }
  .tag.strong {
    border-color: var(--ink);
    color: var(--ink);
  }
  .c-branch code {
    color: var(--ink);
    font-size: 12px;
    overflow-wrap: anywhere;
  }
  .c-changes {
    color: var(--muted);
    font-size: 13px;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  .c-changes.dirty {
    color: var(--ink);
  }
  .c-changes.warn {
    color: var(--error-text);
  }
  .c-changes.warn :global(svg) {
    margin-right: 4px;
    vertical-align: -2px;
  }
  .c-actions {
    width: 1%;
    text-align: right;
    white-space: nowrap;
  }
  .c-actions .btn.small {
    height: 30px;
    margin-right: 4px;
    padding: 0 12px;
    font-size: 13px;
  }
  .foot {
    padding: 10px 16px 12px;
    border-top: 1px solid var(--hairline);
    color: var(--muted);
    font-size: 12px;
  }
  .confirm-field {
    margin: 6px 0 20px;
  }
  .dialog-error {
    margin: -8px 0 16px;
  }
  .prune-list {
    display: grid;
    gap: 4px;
    margin: -8px 0 20px;
    padding: 0;
    list-style: none;
  }
  .prune-list code {
    font-size: 12px;
    overflow-wrap: anywhere;
  }

  @media (max-width: 899px) {
    .worktrees {
      padding: 8px;
    }
    thead {
      display: none;
    }
    tr {
      display: grid;
      grid-template-columns: minmax(0, 1fr) auto;
      border-bottom: 1px solid var(--hairline-soft);
    }
    td,
    td:first-child {
      padding: 4px 12px;
      border-bottom: 0;
    }
    .c-folder {
      grid-column: 1;
      padding-top: 10px;
    }
    .c-branch,
    .c-changes {
      grid-column: 1;
    }
    .c-changes {
      padding-bottom: 10px;
    }
    .c-actions {
      grid-column: 2;
      grid-row: 1 / span 3;
      align-self: center;
      width: auto;
    }
    .c-actions .btn.small {
      height: 44px;
    }
    .tools .btn {
      height: 44px;
    }
  }
</style>
