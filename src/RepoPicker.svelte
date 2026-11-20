<script>
  import { onMount, tick } from 'svelte';
  import Icon from './Icon.svelte';
  import { api, errorText } from './lib/api.js';
  import { pickerSections } from './lib/tabs.js';

  let { target = 'tab', openRepos = [], recent = [], rootName, onchoose, onclearrecent, onclose, onunauthorized } = $props();

  const LISTBOX_ID = 'repo-picker-list';

  let element;
  let input = $state();
  let listbox = $state();
  let repos = $state([]);
  let loading = $state(true);
  let error = $state('');
  let query = $state('');
  let active = $state(0);

  const title = $derived(target === 'window' ? 'Open a repository in a new window' : 'Open a repository in a new tab');
  const sections = $derived(pickerSections(repos, recent, query));
  const options = $derived([
    ...sections.recent.map((repo) => ({ kind: 'recent', repo })),
    ...(sections.recent.length > 0 && query.trim() === '' ? [{ kind: 'clear' }] : []),
    ...sections.groups.flatMap((g) => g.repos.map((repo) => ({ kind: 'repo', repo, folder: g.folder }))),
  ]);
  const optionIndex = (option) => options.indexOf(option);
  const shortName = (repo) => (repo === '.' ? rootName : repo.slice(repo.lastIndexOf('/') + 1));
  const isOpen = (repo) => target === 'tab' && openRepos.includes(repo);

  onMount(async () => {
    element.showModal();
    input?.focus();
    try {
      repos = (await api.repos()).repos;
    } catch (failure) {
      if (failure.status === 401) return onunauthorized?.();
      error = errorText(failure);
    } finally {
      loading = false;
    }
  });

  function choose(option, { inWindow = target === 'window' } = {}) {
    if (!option) return;
    if (option.kind === 'clear') {
      onclearrecent();
      active = 0;
      input?.focus();
      return;
    }
    const problem = onchoose(option.repo, { inWindow });
    if (problem) error = problem;
  }

  async function move(index) {
    if (options.length === 0) return;
    active = (index + options.length) % options.length;
    await tick();
    listbox?.querySelector(`#picker-option-${active}`)?.scrollIntoView({ block: 'nearest' });
  }

  function onkeydown(event) {
    if (event.key === 'ArrowDown') move(active + 1);
    else if (event.key === 'ArrowUp') move(active - 1);
    else if (event.key === 'Enter') choose(options[active], event.shiftKey ? { inWindow: true } : undefined);
    else return;
    event.preventDefault();
  }
</script>

<dialog bind:this={element} class="picker" aria-labelledby="picker-title" {onclose}>
  <h2 class="sr-only" id="picker-title">{title}</h2>
  <div class="search">
    <span class="search-icon" aria-hidden="true"><Icon name="magnifying-glass" size={18} /></span>
    <label class="sr-only" for="picker-search">Find a repository</label>
    <input
      bind:this={input}
      bind:value={query}
      id="picker-search"
      type="text"
      role="combobox"
      aria-expanded="true"
      aria-controls={LISTBOX_ID}
      aria-autocomplete="list"
      aria-activedescendant={options[active] ? `picker-option-${active}` : undefined}
      placeholder={target === 'window' ? 'Find a repository to open in a new window' : 'Find a repository to open in a new tab'}
      autocomplete="off"
      autocapitalize="off"
      spellcheck="false"
      oninput={() => (active = 0)}
      {onkeydown}
    />
  </div>

  <div class="list" id={LISTBOX_ID} role="listbox" aria-label="Repositories" bind:this={listbox}>
    {#if sections.recent.length > 0}
      <div role="group" aria-labelledby="picker-group-recent">
        <div class="group-label" id="picker-group-recent" role="presentation">Recent</div>
        {#each options.filter((o) => o.kind === 'recent' || o.kind === 'clear') as option (option.kind + (option.repo ?? ''))}
          {@render row(option)}
        {/each}
      </div>
    {/if}
    {#each sections.groups as group, g (group.folder ?? '')}
      <div role="group" aria-labelledby="picker-group-{g}">
        <div class="group-label" id="picker-group-{g}" role="presentation">{group.folder ?? 'Workspace'}</div>
        {#each options.filter((o) => o.kind === 'repo' && o.folder === group.folder) as option (option.repo)}
          {@render row(option)}
        {/each}
      </div>
    {/each}
    {#if loading}
      <p class="status">Loading repositories…</p>
    {:else if options.length === 0 && !error}
      <p class="status">{query.trim() ? `No repository matches “${query.trim()}”.` : 'No repositories in this workspace yet.'}</p>
    {/if}
  </div>

  {#if error}
    <p class="error" role="alert">{error}</p>
  {/if}
  <p class="foot" aria-hidden="true">
    <span><kbd>↑</kbd><kbd>↓</kbd> move</span>
    <span><kbd>Enter</kbd> {target === 'window' ? 'new window' : 'new tab'}</span>
    {#if target === 'tab'}<span><kbd>Shift Enter</kbd> new window</span>{/if}
    <span><kbd>Esc</kbd> close</span>
  </p>
</dialog>

{#snippet row(option)}
  {@const index = optionIndex(option)}
  <!-- Keyboard handling lives on the combobox input, as the ARIA combobox pattern prescribes -->
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <div
    class="option"
    class:active={index === active}
    id="picker-option-{index}"
    role="option"
    tabindex="-1"
    aria-selected={index === active}
    onpointermove={() => (active = index)}
    onclick={(e) => choose(option, e.shiftKey ? { inWindow: true } : undefined)}
  >
    {#if option.kind === 'clear'}
      <span class="icon" aria-hidden="true"><Icon name="eraser" size={18} /></span>
      <span class="name plain">Clear recent repositories</span>
    {:else}
      <span class="icon" aria-hidden="true"><Icon name={option.kind === 'recent' ? 'clock-counter-clockwise' : 'git-branch'} size={18} /></span>
      <span class="name">{shortName(option.repo)}</span>
      {#if option.repo !== shortName(option.repo)}<span class="path">{option.repo}</span>{/if}
      {#if isOpen(option.repo)}<span class="badge">open</span>{/if}
    {/if}
  </div>
{/snippet}

<style>
  .picker {
    display: flex;
    flex-direction: column;
    width: min(640px, calc(100vw - 32px));
    max-height: min(640px, calc(100dvh - 96px));
    margin: 72px auto auto;
    padding: 0;
    border: 1px solid var(--hairline-strong);
    border-radius: var(--r-lg);
    background: var(--card);
    color: var(--body);
    overflow: hidden;
  }
  .picker:not([open]) {
    display: none;
  }
  .picker::backdrop {
    background: rgb(20 19 15 / 0.55);
  }
  .search {
    position: relative;
    flex: none;
    border-bottom: 1px solid var(--hairline);
  }
  .search-icon {
    position: absolute;
    top: 50%;
    left: 18px;
    display: inline-flex;
    color: var(--muted);
    transform: translateY(-50%);
    pointer-events: none;
  }
  .search input {
    width: 100%;
    height: 56px;
    padding: 0 18px 0 48px;
    border: 0;
    background: transparent;
    color: var(--ink);
    font-size: 16px;
  }
  .search input::placeholder {
    color: var(--muted);
  }
  .search input:focus-visible {
    outline-offset: -3px;
  }
  .list {
    flex: 1;
    min-height: 0;
    padding: 6px 8px 8px;
    overflow-y: auto;
  }
  .group-label {
    padding: 12px 12px 6px;
    color: var(--muted);
    font-size: 11px;
    font-weight: 600;
    letter-spacing: 0.88px;
    text-transform: uppercase;
  }
  .option {
    display: flex;
    align-items: center;
    gap: 12px;
    min-height: 40px;
    padding: 6px 12px;
    border-radius: var(--r-md);
    color: var(--ink);
    cursor: pointer;
  }
  .option.active {
    background: var(--hairline-soft);
    box-shadow: inset 2px 0 0 var(--ink);
  }
  .icon {
    display: inline-flex;
    flex: none;
    color: var(--muted);
  }
  .name {
    min-width: 0;
    overflow: hidden;
    font: 400 14px var(--mono);
    font-variant-ligatures: none;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .name.plain {
    color: var(--body);
    font-family: var(--sans);
  }
  .path {
    min-width: 0;
    overflow: hidden;
    color: var(--muted);
    font: 400 12px var(--mono);
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .badge {
    flex: none;
    margin-left: auto;
    padding: 0 6px;
    border: 1px solid var(--hairline-strong);
    border-radius: var(--r-xs);
    color: var(--muted);
    font-size: 11px;
  }
  .status {
    padding: 12px;
    color: var(--muted);
    font-size: 13px;
  }
  .error {
    flex: none;
    padding: 10px 20px;
    border-top: 1px solid var(--hairline);
    color: var(--error-text);
    font-size: 13px;
  }
  .foot {
    display: flex;
    flex: none;
    flex-wrap: wrap;
    gap: 6px 16px;
    padding: 10px 20px;
    border-top: 1px solid var(--hairline);
    color: var(--muted);
    font-size: 12px;
  }
  .foot kbd + kbd {
    margin-left: 2px;
  }
  .foot kbd {
    margin-right: 4px;
  }

  @media (pointer: coarse), (max-width: 899px) {
    .picker {
      margin-top: 16px;
      max-height: calc(100dvh - 32px);
    }
    .option {
      min-height: 44px;
    }
    .foot {
      display: none;
    }
  }
</style>
