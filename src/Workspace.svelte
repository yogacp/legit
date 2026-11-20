<script>
  import { onMount, tick } from 'svelte';
  import CloneForm from './CloneForm.svelte';
  import RepoTree from './RepoTree.svelte';
  import { api, errorText } from './lib/api.js';

  let { root, rootKey = null, protocols = ['https', 'ssh'], onopen, onunauthorized } = $props();

  let repos = $state([]);
  let selected = $state(null);
  let tree = $state();
  let cloneForm = $state();
  let loaded = $state(false);
  let listError = $state('');

  export async function refresh() {
    try {
      repos = (await api.repos()).repos;
      listError = '';
    } catch (error) {
      if (error.status === 401) onunauthorized?.();
      else listError = errorText(error);
    } finally {
      loaded = true;
    }
  }

  async function onCloned(folder) {
    await refresh();
    if (repos.includes(folder)) tree?.reveal(folder);
  }

  function onWindowKey(event) {
    if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
    if (document.querySelector('dialog[open]')) return;
    if (event.target instanceof HTMLElement && event.target.matches('input, textarea, select')) return;
    if (event.key === 'c') cloneForm?.focus();
    else if (event.key === 'r') refresh();
    else return;
    event.preventDefault();
  }

  onMount(async () => {
    await refresh();
    await tick();
    document.getElementById('list-repos')?.focus();
  });
</script>

<svelte:window onkeydown={onWindowKey} />

<div class="workspace" id="main">
  <div class="list">
    <RepoTree
      bind:this={tree}
      bind:selected
      {root}
      {rootKey}
      {repos}
      {loaded}
      error={listError}
      {onopen}
      onrefresh={refresh}
    />
  </div>

  <section class="clone" aria-labelledby="clone-title">
    <h2 id="clone-title">Clone a repository</h2>
    <p class="lead">Copies a remote repository into <code>{root}</code>. Private repositories use the credentials already saved in git on this computer.</p>

    <CloneForm bind:this={cloneForm} {root} {protocols} shortcut="c" ondone={onCloned} {onopen} {onunauthorized} />
  </section>
</div>

<style>
  .workspace {
    display: grid;
    grid-template-columns: minmax(280px, 1fr) minmax(0, 520px);
    gap: 12px;
    min-height: 0;
    padding: 12px;
  }
  .list {
    display: grid;
    min-height: 0;
  }

  .clone {
    align-self: start;
    max-height: 100%;
    overflow: auto;
    padding: 24px;
    border: 1px solid var(--hairline);
    border-radius: var(--r-lg);
    background: var(--card);
  }
  h2 {
    color: var(--ink);
    font-size: 22px;
    font-weight: 400;
    letter-spacing: -0.11px;
    line-height: 1.3;
  }
  .lead {
    margin: 6px 0 24px;
  }
  .lead code {
    color: var(--ink);
    font-size: 12px;
    overflow-wrap: anywhere;
  }

  @media (max-width: 899px) {
    .workspace {
      grid-template-columns: minmax(0, 1fr);
      grid-template-rows: minmax(240px, 1fr) auto;
      overflow-y: auto;
      padding: 8px;
    }
    .clone {
      max-height: none;
      padding: 20px 16px;
    }
    }
</style>
