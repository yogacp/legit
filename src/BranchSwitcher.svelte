<script>
  import { tick } from 'svelte';
  import Icon from './Icon.svelte';
  import { errorText } from './lib/api.js';
  import { branchOptions, localNameOf, newBranchName } from './lib/branch-filter.js';

  let { branch, local, loadRemotes, disabledReason = '', onswitch, oncreate, onworktree } = $props();

  const LISTBOX_ID = 'branch-switcher-list';

  let open = $state(false);
  let query = $state('');
  let active = $state(0);
  let remote = $state({ loading: false, error: '', branches: [] });
  let wrapper = $state();
  let trigger = $state();
  let input = $state();
  let listbox = $state();

  const label = $derived(branch === '(detached)' ? 'detached HEAD' : (branch ?? '…'));
  const groups = $derived(branchOptions(local, remote.branches, query));
  const createName = $derived(newBranchName(local, remote.branches, query));
  const options = $derived([
    ...groups.local.map((b) => ({ id: `local:${b.name}`, name: b.name, current: Boolean(b.current), remote: false })),
    ...groups.remote.map((b) => ({ id: `remote:${b.name}`, name: b.name, local: localNameOf(b), current: false, remote: true })),
    ...(createName || query.trim() === '' ? [{ id: 'create', name: createName, create: true }] : []),
    ...(onworktree && query.trim() === '' ? [{ id: 'worktree', worktree: true }] : []),
  ]);
  const createOption = $derived(options.find((o) => o.create));
  const worktreeOption = $derived(options.find((o) => o.worktree));
  const branchCount = $derived(options.filter((o) => !o.create && !o.worktree).length);
  const optionId = (option) => `branch-option-${options.indexOf(option)}`;

  export function openMenu() {
    if (!open) show();
  }

  async function show() {
    if (disabledReason) return;
    open = true;
    query = '';
    active = Math.max(0, options.findIndex((o) => o.current));
    await tick();
    input?.focus();
    remote = { ...remote, loading: true, error: '' };
    try {
      remote = { loading: false, error: '', branches: (await loadRemotes()).branches };
    } catch (error) {
      remote = { loading: false, error: errorText(error), branches: [] };
    }
  }

  function hide({ focusTrigger = true } = {}) {
    open = false;
    if (focusTrigger) trigger?.focus();
  }

  function choose(option) {
    if (!option) return;
    hide();
    if (option.worktree) onworktree();
    else if (option.create) oncreate(option.name);
    else if (!option.current) onswitch({ name: option.name, remote: option.remote, local: option.local ?? option.name });
  }

  async function move(index) {
    if (options.length === 0) return;
    active = (index + options.length) % options.length;
    await tick();
    listbox?.querySelector(`#branch-option-${active}`)?.scrollIntoView({ block: 'nearest' });
  }

  function onInputKey(event) {
    if (event.key === 'ArrowDown') move(active + 1);
    else if (event.key === 'ArrowUp') move(active - 1);
    else if (event.key === 'Enter') choose(options[active]);
    else if (event.key === 'Escape') hide();
    else if (event.key === 'Tab') return hide({ focusTrigger: false });
    else return;
    event.preventDefault();
    event.stopPropagation();
  }

  function onTriggerKey(event) {
    if (event.key === 'ArrowDown' && !open) {
      event.preventDefault();
      show();
    }
  }

  function onOutside(event) {
    if (open && wrapper && !wrapper.contains(event.target)) hide({ focusTrigger: false });
  }
</script>

<svelte:window onpointerdowncapture={onOutside} />

<div class="switcher" bind:this={wrapper}>
  <button
    bind:this={trigger}
    type="button"
    class="trigger"
    aria-haspopup="listbox"
    aria-expanded={open}
    aria-disabled={disabledReason ? 'true' : undefined}
    aria-label="Branch: {label}. Switch branch"
    title={disabledReason || `Switch branch (current: ${label})`}
    onclick={() => (open ? hide() : show())}
    onkeydown={onTriggerKey}
  >
    <Icon name="git-branch" size={16} />
    <span class="name">{label}</span>
    <Icon name="caret-down" size={14} />
  </button>

  {#if open}
    <div class="popover">
      <div class="search">
        <label class="sr-only" for="branch-search">Find a branch</label>
        <span class="search-icon" aria-hidden="true"><Icon name="magnifying-glass" size={16} /></span>
        <input
          bind:this={input}
          bind:value={query}
          id="branch-search"
          class="field"
          type="text"
          role="combobox"
          aria-expanded="true"
          aria-controls={LISTBOX_ID}
          aria-autocomplete="list"
          aria-activedescendant={options[active] ? `branch-option-${active}` : undefined}
          placeholder="Find a branch"
          autocomplete="off"
          autocapitalize="off"
          spellcheck="false"
          oninput={() => (active = 0)}
          onkeydown={onInputKey}
        />
      </div>

      <div class="list" id={LISTBOX_ID} role="listbox" aria-label="Branches" bind:this={listbox}>
        {#if groups.local.length > 0}
          <div role="group" aria-labelledby="branch-group-local">
            <div class="group-label" id="branch-group-local" role="presentation">Local</div>
            {#each options.filter((o) => !o.remote && !o.create && !o.worktree) as option (option.id)}
              {@render row(option)}
            {/each}
          </div>
        {/if}
        {#if groups.remote.length > 0}
          <div role="group" aria-labelledby="branch-group-remote">
            <div class="group-label" id="branch-group-remote" role="presentation">Remote</div>
            {#each options.filter((o) => o.remote) as option (option.id)}
              {@render row(option)}
            {/each}
          </div>
        {/if}
        {#if branchCount === 0 && !remote.loading}
          <p class="empty">No branch matches “{query.trim()}”.</p>
        {/if}
        {#if createOption || worktreeOption}
          <div class="create-group">
            {#if createOption}{@render row(createOption)}{/if}
            {#if worktreeOption}{@render row(worktreeOption)}{/if}
          </div>
        {/if}
      </div>

      {#if remote.loading}
        <p class="status">Loading remote branches…</p>
      {:else if remote.error}
        <p class="status error" role="alert">Could not load remote branches: {remote.error}</p>
      {/if}
    </div>
  {/if}
</div>

{#snippet row(option)}
  {@const index = options.indexOf(option)}
  <!-- Keyboard handling lives on the combobox input, as the ARIA combobox pattern prescribes -->
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <div
    class="option"
    id={optionId(option)}
    role="option"
    tabindex="-1"
    aria-selected={index === active}
    class:active={index === active}
    onpointermove={() => (active = index)}
    onclick={() => choose(option)}
  >
    {#if option.worktree}
      <span class="mark" aria-hidden="true"><Icon name="folder" size={14} /></span>
      <span class="create-label">New worktree…</span>
    {:else if option.create}
      <span class="mark" aria-hidden="true"><Icon name="plus" size={14} /></span>
      {#if option.name}
        <span class="create-label">Create branch <code class="option-name" title={option.name}>{option.name}</code></span>
        <span class="hint">from {label}</span>
      {:else}
        <span class="create-label">Create branch…</span>
      {/if}
    {:else}
      <span class="mark" aria-hidden="true">{#if option.current}<Icon name="check" size={14} />{/if}</span>
      <code class="option-name" class:current={option.current} title={option.name}>{option.name}</code>
    {/if}
    {#if option.current}
      <span class="hint">current</span>
    {:else if option.remote}
      <span class="hint">creates {option.local}</span>
    {/if}
  </div>
{/snippet}

<style>
  .switcher {
    position: relative;
    min-width: 0;
  }
  .trigger {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    max-width: 100%;
    min-height: 38px;
    padding: 0 10px;
    border: 1px solid var(--hairline-strong);
    border-radius: var(--r-md);
    background: var(--canvas-soft);
    color: var(--ink);
    font: 500 13px var(--sans);
    cursor: pointer;
    touch-action: manipulation;
    transition: background-color var(--ease);
  }
  .trigger:hover:not([aria-disabled='true']),
  .trigger[aria-expanded='true'] {
    background: var(--card);
  }
  .trigger[aria-disabled='true'] {
    color: var(--muted);
    cursor: not-allowed;
  }
  .name {
    min-width: 0;
    max-width: 240px;
    overflow: hidden;
    font: 400 13px var(--mono);
    font-variant-ligatures: none;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .popover {
    position: absolute;
    top: calc(100% + 6px);
    left: 0;
    z-index: 50;
    width: min(380px, calc(100vw - 16px));
    padding: 6px;
    border: 1px solid var(--hairline-strong);
    border-radius: var(--r-md);
    background: var(--card);
  }
  .search {
    position: relative;
    margin-bottom: 6px;
  }
  .search-icon {
    position: absolute;
    top: 50%;
    left: 12px;
    display: inline-flex;
    color: var(--muted);
    transform: translateY(-50%);
    pointer-events: none;
  }
  .search .field {
    height: 38px;
    padding-left: 36px;
    font-size: 13px;
  }
  .list {
    max-height: min(320px, 50dvh);
    overflow-y: auto;
  }
  .group-label {
    padding: 8px 10px 4px;
    color: var(--muted);
    font-size: 11px;
    font-weight: 600;
    letter-spacing: 0.88px;
    text-transform: uppercase;
  }
  .option {
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 32px;
    padding: 4px 10px;
    border-radius: var(--r-sm);
    cursor: pointer;
  }
  .option.active {
    background: var(--hairline-soft);
    box-shadow: inset 2px 0 0 var(--ink);
  }
  .mark {
    display: inline-flex;
    flex: none;
    width: 14px;
    color: var(--ink);
  }
  .option-name {
    min-width: 0;
    overflow: hidden;
    color: var(--body);
    font-size: 13px;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .option-name.current {
    color: var(--ink);
    font-weight: 500;
  }
  .hint {
    flex: none;
    margin-left: auto;
    max-width: 45%;
    overflow: hidden;
    color: var(--muted);
    font-size: 12px;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .create-group {
    margin-top: 6px;
    padding-top: 6px;
    border-top: 1px solid var(--hairline);
  }
  .create-label {
    display: inline-flex;
    gap: 6px;
    min-width: 0;
    overflow: hidden;
    color: var(--ink);
    font-size: 13px;
    white-space: nowrap;
  }
  .create-label .option-name {
    color: var(--ink);
  }
  .empty,
  .status {
    padding: 8px 10px;
    color: var(--muted);
    font-size: 13px;
  }
  .status.error {
    color: var(--error-text);
  }

  @media (pointer: coarse), (max-width: 899px) {
    .trigger,
    .search .field {
      min-height: 44px;
    }
    .option {
      min-height: 44px;
    }
    .name {
      max-width: 160px;
    }
  }
</style>
