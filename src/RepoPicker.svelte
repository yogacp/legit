<script>
  import { onMount, tick } from 'svelte';
  import CloneForm from './CloneForm.svelte';
  import HostedRepos from './HostedRepos.svelte';
  import Icon from './Icon.svelte';
  import { api, errorText } from './lib/api.js';
  import { cloneUrlFromQuery } from './lib/remote.js';
  import { pickerSections } from './lib/tabs.js';

  let {
    target = 'tab',
    startOn = 'list',
    openRepos = [],
    recent = [],
    rootName,
    root,
    protocols = ['https', 'ssh'],
    onchoose,
    onclearrecent,
    onclose,
    onunauthorized,
  } = $props();

  const LISTBOX_ID = 'repo-picker-list';

  let element;
  let input = $state();
  let listbox = $state();
  let repos = $state([]);
  let loading = $state(true);
  let error = $state('');
  let query = $state('');
  let active = $state(0);
  let view = $state('list');
  let backTo = 'list';
  let cloneUrl = $state('');

  const title = $derived(target === 'window' ? 'Open a repository in a new window' : 'Open a repository in a new tab');
  const sections = $derived(pickerSections(repos, recent, query));
  const cloneSuggestion = $derived(cloneUrlFromQuery(query, protocols));
  const options = $derived([
    { kind: 'clone', url: cloneSuggestion },
    ...sections.recent.map((repo) => ({ kind: 'recent', repo })),
    ...(sections.recent.length > 0 && query.trim() === '' ? [{ kind: 'clear' }] : []),
    ...sections.groups.flatMap((g) => g.repos.map((repo) => ({ kind: 'repo', repo, folder: g.folder }))),
  ]);
  const repoCount = $derived(options.length - 1);
  // The clone row is always first, but plain searches start on the first repository so Enter keeps opening repositories
  const firstActive = $derived(cloneSuggestion || repoCount === 0 ? 0 : 1);
  const optionIndex = (option) => options.indexOf(option);
  const shortName = (repo) => (repo === '.' ? rootName : repo.slice(repo.lastIndexOf('/') + 1));
  const isOpen = (repo) => target === 'tab' && openRepos.includes(repo);

  onMount(async () => {
    element.showModal();
    if (startOn === 'clone') showClone('');
    else if (startOn === 'hosted') view = 'hosted';
    input?.focus();
    try {
      repos = (await api.repos()).repos;
    } catch (failure) {
      if (failure.status === 401) return onunauthorized?.();
      error = errorText(failure);
    } finally {
      loading = false;
      active = firstActive;
    }
  });

  function open(repo, inWindow) {
    const problem = onchoose(repo, { inWindow });
    if (problem) error = problem;
  }

  async function showClone(url) {
    backTo = view === 'hosted' ? 'hosted' : 'list';
    cloneUrl = url ?? '';
    error = '';
    view = 'clone';
  }

  async function showList() {
    view = backTo === 'hosted' && view === 'clone' ? 'hosted' : 'list';
    backTo = 'list';
    error = '';
    await tick();
    input?.focus();
  }

  async function switchView(next) {
    view = next;
    backTo = 'list';
    error = '';
    await tick();
    input?.focus();
  }

  function choose(option, { inWindow = target === 'window' } = {}) {
    if (!option) return;
    if (option.kind === 'clone') return showClone(option.url);
    if (option.kind === 'clear') {
      onclearrecent();
      active = firstActive;
      input?.focus();
      return;
    }
    open(option.repo, inWindow);
  }

  // Opens what this picker cloned; a clone that was already running elsewhere only offers the button
  function onCloned(folder, { startedHere }) {
    if (startedHere) open(folder, target === 'window');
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
  {#if view === 'clone'}
    <div class="clone-head">
      <button class="back" type="button" onclick={showList} aria-label="Back to the repository list">
        <Icon name="caret-left" size={18} />
      </button>
      <div class="clone-title">
        <h3>Clone a repository</h3>
        <span class="clone-target">Opens in a new {target === 'window' ? 'window' : 'tab'} when it finishes</span>
      </div>
    </div>
    <div class="clone-body">
      <p class="clone-lead">Copies a remote repository into <code>{root}</code>. Private repositories use the credentials already saved in git on this computer.</p>
      <CloneForm
        {root}
        {protocols}
        initialUrl={cloneUrl}
        autofocus
        openLabel={target === 'window' ? 'Open in a new window' : 'Open in a new tab'}
        ondone={onCloned}
        onopen={(folder) => open(folder, target === 'window')}
        {onunauthorized}
      />
    </div>
    {#if error}
      <p class="error" role="alert">{error}</p>
    {/if}
  {:else if view === 'hosted'}
    {@render switcher()}
    <HostedRepos onpick={(url) => showClone(url)} {onunauthorized} />
  {:else}
    {@render switcher()}
    <div class="search">
      <span class="search-icon" aria-hidden="true"><Icon name="magnifying-glass" size={18} /></span>
      <label class="sr-only" for="picker-search">Find a repository or paste a URL to clone</label>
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
        placeholder={target === 'window' ? 'Find a repository to open in a new window, or paste a URL' : 'Find a repository to open in a new tab, or paste a URL'}
        autocomplete="off"
        autocapitalize="off"
        spellcheck="false"
        oninput={() => (active = firstActive)}
        {onkeydown}
      />
    </div>

    <div class="list" id={LISTBOX_ID} role="listbox" aria-label="Repositories" bind:this={listbox}>
      <div class="actions-group">
        {@render row(options[0])}
      </div>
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
      {:else if repoCount === 0 && !error && !cloneSuggestion}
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
  {/if}
</dialog>

{#snippet switcher()}
  <div class="switcher" role="group" aria-label="Where the repositories are">
    <button type="button" class="switch" aria-pressed={view === 'list'} onclick={() => switchView('list')}>Local</button>
    <button type="button" class="switch" aria-pressed={view === 'hosted'} onclick={() => switchView('hosted')}>Remote</button>
  </div>
{/snippet}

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
    {#if option.kind === 'clone'}
      <span class="icon" aria-hidden="true"><Icon name="download-simple" size={18} /></span>
      {#if option.url}
        <span class="name plain">Clone</span>
        <span class="path url">{option.url}</span>
      {:else}
        <span class="name plain">Clone a repository…</span>
      {/if}
    {:else if option.kind === 'clear'}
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
  .switcher {
    display: inline-flex;
    align-self: flex-start;
    margin: 12px 16px 0;
    padding: 3px;
    border: 1px solid var(--hairline-strong);
    border-radius: var(--r-md);
    background: var(--canvas-soft);
  }
  .switch {
    min-height: 28px;
    padding: 0 14px;
    border: 0;
    border-radius: var(--r-sm);
    background: transparent;
    color: var(--body);
    font: 500 13px var(--sans);
    cursor: pointer;
  }
  .switch[aria-pressed='true'] {
    background: var(--card);
    box-shadow: inset 0 0 0 1px var(--control-border);
    color: var(--ink);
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
  /* flex-basis auto, not 0: the system WebKit of the macOS app sizes this dialog from its content and would collapse a 0 basis */
  .list {
    flex: 1 1 auto;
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
  .actions-group {
    padding-bottom: 6px;
    border-bottom: 1px solid var(--hairline);
  }
  .clone-head {
    display: flex;
    flex: none;
    align-items: center;
    gap: 10px;
    min-height: 60px;
    padding: 8px 18px 8px 8px;
    border-bottom: 1px solid var(--hairline);
  }
  .clone-head h3 {
    color: var(--ink);
    font-size: 16px;
    font-weight: 500;
  }
  .clone-title {
    display: grid;
    min-width: 0;
  }
  .clone-target {
    color: var(--muted);
    font-size: 12px;
  }
  .back {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 40px;
    height: 40px;
    border: 0;
    border-radius: var(--r-sm);
    background: transparent;
    color: var(--body);
    cursor: pointer;
  }
  .back:hover {
    background: var(--hairline-soft);
    color: var(--ink);
  }
  .clone-body {
    flex: 1 1 auto;
    min-height: 0;
    padding: 20px 24px 24px;
    overflow-y: auto;
  }
  .clone-lead {
    margin-bottom: 20px;
    font-size: 13px;
  }
  .clone-lead code {
    color: var(--ink);
    font-size: 12px;
    overflow-wrap: anywhere;
  }
  .path.url {
    color: var(--ink);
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
