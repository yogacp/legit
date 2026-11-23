<script>
  import { onMount, tick } from 'svelte';
  import Icon from './Icon.svelte';
  import Panel from './Panel.svelte';
  import { api, errorText } from './lib/api.js';

  let {
    start = null,
    current = null,
    chooseLabel = 'Use this folder',
    cannotChoose = 'This folder cannot be the workspace',
    showSuggestions = true,
    unlistedNote = '',
    browse = (path) => api.folders(path),
    mkdir = (parent, name) => api.createFolder(parent, name),
    onchoose,
    oncancel,
    onunauthorized,
  } = $props();

  let listing = $state(null);
  let suggestions = $state([]);
  let cursor = $state(0);
  let error = $state('');
  let loading = $state(false);
  let choosing = $state(false);
  let creating = $state(null);

  const items = $derived((listing?.entries ?? []).map((entry) => ({ ...entry, key: entry.path })));
  const crumbs = $derived(listing?.crumbs ?? []);

  function fail(err) {
    if (err?.status === 401) onunauthorized?.();
    else error = errorText(err);
  }

  async function open(path, { focus = true } = {}) {
    loading = true;
    error = '';
    try {
      listing = await browse(path);
      cursor = 0;
      creating = null;
      if (focus) {
        await tick();
        document.getElementById('list-folders')?.focus();
      }
    } catch (err) {
      fail(err);
    } finally {
      loading = false;
    }
  }

  async function choose() {
    if (!listing?.canChoose || choosing) return;
    choosing = true;
    error = '';
    try {
      await onchoose(listing.path, listing);
    } catch (err) {
      fail(err);
    } finally {
      choosing = false;
    }
  }

  async function createFolder(event) {
    event.preventDefault();
    const name = creating.name.trim();
    if (!name) {
      creating.error = 'Enter a folder name.';
      return;
    }
    try {
      const made = await mkdir(listing.path, name);
      await open(made.path);
    } catch (err) {
      if (err?.status === 401) return onunauthorized?.();
      creating.error = errorText(err);
    }
  }

  async function startCreating() {
    creating = { name: '', error: '' };
    await tick();
    document.getElementById('new-folder-name')?.focus();
  }

  onMount(async () => {
    if (showSuggestions) {
      try {
        suggestions = (await api.folderSuggestions()).suggestions;
      } catch (err) {
        fail(err);
      }
    }
    await open(start ?? null, { focus: true });
  });
</script>

<div class="picker">
  {#if suggestions.length > 0}
    <div class="quick" role="group" aria-label="Common folders">
      <span class="quick-label">Common folders</span>
      {#each suggestions as s (s.path)}
        <button type="button" class="chip" aria-pressed={listing?.path === s.path} onclick={() => open(s.path)}>
          <Icon name="folder" size={14} />{s.display}
        </button>
      {/each}
    </div>
  {/if}

  <nav class="crumbs" aria-label="Folder path">
    {#each crumbs as crumb, i (crumb.path)}
      {#if i > 0 && !/[\\/]$/.test(crumbs[i - 1].label)}<span class="slash" aria-hidden="true">/</span>{/if}
      {#if i === crumbs.length - 1}
        <span class="crumb current" aria-current="location">{crumb.label}</span>
      {:else}
        <button type="button" class="crumb" onclick={() => open(crumb.path)}>{crumb.label}</button>
      {/if}
    {/each}
  </nav>

  <div class="list">
    <Panel
      id="folders"
      title="Folders"
      {items}
      {cursor}
      empty={loading ? 'Loading…' : 'No folders here.'}
      onmove={(i) => (cursor = i)}
      onactivate={(item) => open(item.path)}
      onfocus={() => {}}
      keys={{
        Enter: (item) => item && open(item.path),
        ArrowRight: (item) => item && open(item.path),
        l: (item) => item && open(item.path),
        Backspace: () => listing?.parent && open(listing.parent),
        ArrowLeft: () => listing?.parent && open(listing.parent),
        h: () => listing?.parent && open(listing.parent),
      }}
    >
      {#snippet actions()}
        <button class="icon-btn" type="button" disabled={!listing?.parent} onclick={() => open(listing.parent)} aria-label="Up one folder" title="Up (Backspace)">
          <Icon name="caret-left" />
        </button>
        <button class="icon-btn" type="button" disabled={!listing} onclick={startCreating} aria-label="New folder here" title="New folder">
          <Icon name="plus" />
        </button>
      {/snippet}
      {#snippet row(item)}
        <span class="folder-icon" aria-hidden="true"><Icon name="folder" size={16} /></span>
        <span class="name">{item.name}</span>
        {#if item.isRepo}<span class="repo-tag">git repo</span>{/if}
        {#if item.path === current}<span class="repo-tag">current workspace</span>{/if}
      {/snippet}
    </Panel>
  </div>

  {#if creating}
    <form class="create" onsubmit={createFolder} novalidate>
      <label class="field-label" for="new-folder-name">New folder in {listing?.display}</label>
      <div class="create-row">
        <input
          id="new-folder-name"
          class="field"
          type="text"
          bind:value={creating.name}
          autocomplete="off"
          spellcheck="false"
          placeholder="Projects"
          aria-invalid={creating.error ? 'true' : undefined}
          aria-describedby={creating.error ? 'new-folder-error' : undefined}
          onkeydown={(e) => e.key === 'Escape' && (e.preventDefault(), (creating = null))}
        />
        <button class="btn" type="button" onclick={() => (creating = null)}>Cancel</button>
        <button class="btn primary" type="submit">Create</button>
      </div>
      {#if creating.error}<p class="field-error" id="new-folder-error">{creating.error}</p>{/if}
    </form>
  {/if}

  {#if error}<p class="field-error" role="alert">{error}</p>{/if}

  <div class="footer">
    <p class="selected">
      {#if listing}
        <span class="sel-label">Selected</span> <code>{listing.display}</code>
        {#if !listing.canChoose}<span class="hint">{listing.reason ?? cannotChoose}.</span>
        {:else if listing.isRepo}<span class="hint">This folder is itself a git repository.</span>{/if}
        {#if unlistedNote && listing.listed === false}<span class="hint" role="status">{unlistedNote}</span>{/if}
      {/if}
    </p>
    <div class="dialog-actions">
      {#if oncancel}<button class="btn" type="button" onclick={oncancel}>Cancel</button>{/if}
      <button class="btn primary" type="button" disabled={!listing?.canChoose || choosing} aria-busy={choosing} onclick={choose}>{chooseLabel}</button>
    </div>
  </div>
</div>

<style>
  .picker {
    display: grid;
    gap: 12px;
    min-width: 0;
  }
  .quick {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
  }
  .quick-label {
    margin-right: 4px;
    color: var(--muted);
    font-size: 12px;
  }
  .chip {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-height: 30px;
    padding: 0 10px;
    border: 1px solid var(--hairline-strong);
    border-radius: var(--r-sm);
    background: var(--card);
    color: var(--ink);
    font: 400 13px var(--mono);
    font-variant-ligatures: none;
    cursor: pointer;
    transition: background-color var(--ease);
  }
  .chip:hover {
    background: var(--hairline-soft);
  }
  .chip[aria-pressed='true'] {
    border-color: var(--ink);
  }
  .crumbs {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 2px;
    min-width: 0;
    font: 400 13px var(--mono);
    font-variant-ligatures: none;
  }
  .crumb {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    padding: 2px 6px;
    border: 0;
    border-radius: var(--r-xs);
    background: none;
    color: var(--body);
    font: inherit;
    cursor: pointer;
  }
  .crumb:hover {
    background: var(--hairline-soft);
    color: var(--ink);
  }
  .crumb.current {
    color: var(--ink);
    font-weight: 500;
    cursor: default;
  }
  .slash {
    color: var(--muted);
  }
  .list {
    display: grid;
    height: min(46dvh, 380px);
    min-height: 200px;
  }
  .folder-icon {
    display: inline-flex;
    color: var(--muted);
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
  .repo-tag {
    flex: none;
    padding: 0 6px;
    border: 1px solid var(--hairline-strong);
    border-radius: var(--r-xs);
    color: var(--body);
    font-size: 11px;
  }
  .create {
    display: grid;
    gap: 6px;
  }
  .create-row {
    display: flex;
    gap: 8px;
  }
  .create-row .field {
    flex: 1;
    min-width: 0;
  }
  .footer {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
  }
  .selected {
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .sel-label {
    color: var(--muted);
    font-size: 12px;
  }
  .selected code {
    color: var(--ink);
    font-size: 13px;
  }
  .hint {
    display: block;
    color: var(--muted);
    font-size: 12px;
  }
  @media (pointer: coarse), (max-width: 899px) {
    .chip,
    .crumb {
      min-height: 44px;
    }
    .crumb {
      min-width: 44px;
    }
    .create-row {
      flex-wrap: wrap;
    }
  }
</style>
