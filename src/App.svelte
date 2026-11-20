<script>
  import { onMount } from 'svelte';
  import Dialog from './Dialog.svelte';
  import DoctorDialog from './DoctorDialog.svelte';
  import FolderPicker from './FolderPicker.svelte';
  import Icon from './Icon.svelte';
  import RepoView from './RepoView.svelte';
  import Workspace from './Workspace.svelte';
  import { api, errorText, initToken } from './lib/api.js';
  import { cycleTheme, theme } from './lib/theme.svelte.js';

  const THEME_ICON = { system: 'desktop', light: 'sun', dark: 'moon' };
  const COPYRIGHT = `Copyright © ${new Date().getFullYear()} Eigerindo Multi Produk Industri, Inc. All rights reserved.`;
  const KEYS = [
    ['Anywhere', [['?', 'Show this list'], ['t', 'Switch theme'], ['r', 'Refresh']]],
    [
      'Repositories',
      [
        ['j / k, ↑ / ↓', 'Move in the list'],
        ['Enter / Space', 'Open the repository'],
        ['Shift Enter', 'Open the repository in a new window'],
        ['Shift F10', 'Open the actions menu (or right-click a repository)'],
        ['c', 'Go to the clone form'],
      ],
    ],
    [
      'Inside a repository',
      [
        ['1 – 3', 'Focus Files, Commits, Stash'],
        ['b', 'Open the branch list: switch to or create a branch'],
        ['Space', 'Stage / unstage a file'],
        ['a', 'Stage all, or unstage all when nothing is left'],
        ['d', 'Discard a file, drop a stash (asks first)'],
        ['n', 'New stash (in the Stash panel)'],
        ['g', 'Pop the selected stash'],
        ['c', 'Write a commit message'],
        ['Ctrl / ⌘ Enter', 'Commit from the message box'],
        ['h / w', 'Switch to History / Working copy'],
      ],
    ],
    [
      'History',
      [
        ['j / k, ↑ / ↓', 'Move between commits'],
        ['. or Shift F10', 'Open the actions menu (or right-click a commit)'],
        ['Enter', 'Go to the changed files'],
      ],
    ],
  ];

  let unauthorized = $state(false);
  let meta = $state(null);
  let metaError = $state('');
  let repo = $state(readRepo());
  let repoStatus = $state(null);
  let dialog = $state(null);
  let repoView = $state();
  let workspace = $state();

  function readRepo() {
    return new URL(window.location.href).searchParams.get('repo');
  }

  function navigate(name) {
    const url = new URL(window.location.href);
    if (name) url.searchParams.set('repo', name);
    else url.searchParams.delete('repo');
    window.history.pushState(null, '', `${url.pathname}${url.search}`);
    repo = name;
    repoStatus = null;
  }

  function refresh() {
    (repo ? repoView : workspace)?.refresh();
  }

  function skipToContent(event) {
    event.preventDefault();
    document.getElementById(repo ? 'list-files' : 'list-repos')?.focus();
  }

  function onWindowKey(event) {
    if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
    if (dialog || document.querySelector('dialog[open]')) return;
    if (event.target instanceof HTMLElement && event.target.matches('input, textarea, select')) return;
    if (event.key === '?') dialog = 'help';
    else if (event.key === 't') cycleTheme();
    else return;
    event.preventDefault();
  }

  // FolderPicker shows the error when this throws
  async function chooseWorkspace(path) {
    await api.setWorkspace(path);
    meta = await api.meta();
    dialog = null;
    if (repo) navigate(null);
    workspace?.refresh();
  }

  $effect(() => {
    const branch = repoStatus?.branch === '(detached)' ? 'detached HEAD' : repoStatus?.branch;
    if (repo) document.title = branch ? `${repo} · ${branch} · Legit` : `${repo} · Legit`;
    else document.title = meta && !meta.root ? 'Choose workspace · Legit' : 'Repositories · Legit';
  });

  onMount(async () => {
    if (!initToken()) {
      unauthorized = true;
      return;
    }
    try {
      meta = await api.meta();
    } catch (error) {
      if (error.status === 401) unauthorized = true;
      else metaError = errorText(error);
    }
  });
</script>

<svelte:window
  onkeydown={onWindowKey}
  onpopstate={() => {
    repo = readRepo();
    repoStatus = null;
  }}
/>

{#if unauthorized}
  <main class="gate">
    <h1>Open Legit from its link</h1>
    <p>
      This page needs the session token that the server prints in your terminal (or in <code>docker compose logs</code>) when it
      starts. Open that full link, which ends in <code>/?t=…</code>.
    </p>
  </main>
  <footer class="copyright fixed">{COPYRIGHT}</footer>
{:else}
  <div class="app">
    <a class="skip" href="#main" onclick={skipToContent}>Skip to content</a>
    <header class="top">
      <a class="brand" href="/" onclick={(e) => (e.preventDefault(), navigate(null))} aria-label="Legit, all repositories">
        <span class="brand-mark"><Icon name="git-branch" size={20} /></span>
        <span class="wordmark"><span class="le">Le</span><span class="git">git</span></span>
      </a>

      <nav class="crumbs" aria-label="Location">
        {#if repo}
          <a class="crumb-link" href="/" onclick={(e) => (e.preventDefault(), navigate(null))}>
            <Icon name="caret-left" size={16} /><span class="crumb-text">Repositories</span>
          </a>
          <code class="repo-name" aria-current="page" title={repo}>{repo}</code>
          {#if repoStatus}
            {#if repoStatus.ahead > 0}
              <span class="sync"><Icon name="arrow-up" size={14} />{repoStatus.ahead}<span class="sr-only"> commits ahead of upstream</span></span>
            {/if}
            {#if repoStatus.behind > 0}
              <span class="sync"><Icon name="arrow-down" size={14} />{repoStatus.behind}<span class="sr-only"> commits behind upstream</span></span>
            {/if}
          {/if}
        {:else if meta?.root}
          <code class="root" aria-current="page" title={meta.rootPath}>{meta.root}</code>
          {#if meta.rootLocked}
            <span class="locked" title="Set by the environment or the command line">fixed</span>
          {:else}
            <button class="change-root" type="button" onclick={() => (dialog = 'workspace')} aria-label="Change workspace folder" title="Change workspace folder">
              <Icon name="folder" size={16} /><span class="change-text">Change</span>
            </button>
          {/if}
        {/if}
      </nav>

      <div class="tools">
        <button class="icon-btn" type="button" onclick={refresh} aria-label="Refresh" aria-keyshortcuts="r" title="Refresh (r)">
          <Icon name="arrow-clockwise" />
        </button>
        <button class="icon-btn" type="button" onclick={() => (dialog = 'doctor')} aria-label="Run doctor" title="Doctor: check git and this repository">
          <Icon name="stethoscope" />
        </button>
        <button
          class="icon-btn"
          type="button"
          onclick={cycleTheme}
          aria-label="Theme: {theme.mode}. Switch theme"
          aria-keyshortcuts="t"
          title="Theme: {theme.mode} (t)"
        >
          <Icon name={THEME_ICON[theme.mode]} />
        </button>
        <button class="icon-btn" type="button" onclick={() => (dialog = 'help')} aria-label="Keyboard shortcuts" aria-keyshortcuts="?" title="Shortcuts (?)">
          <Icon name="question" />
        </button>
      </div>
    </header>

    {#if metaError}
      <main class="gate">
        <h1>Legit could not start</h1>
        <p role="alert">{metaError}</p>
      </main>
    {:else if meta && !meta.root}
      <main class="first-run" id="main">
        <h1>Choose your workspace folder</h1>
        <p class="first-lead">
          Legit lists the git repositories inside this folder and clones new ones into it. Pick the folder where you keep your projects; you can
          change it later.
        </p>
        <FolderPicker onchoose={chooseWorkspace} onunauthorized={() => (unauthorized = true)} />
      </main>
    {:else if meta}
      {#if repo}
        {#key repo}
          <RepoView
            bind:this={repoView}
            {repo}
            onstatus={(s) => (repoStatus = s)}
            onunauthorized={() => (unauthorized = true)}
            onclose={() => navigate(null)}
            ondoctor={() => (dialog = 'doctor')}
          />
        {/key}
      {:else}
        <Workspace
          bind:this={workspace}
          root={meta.root}
          rootKey={meta.rootPath}
          protocols={meta.protocols}
          onopen={navigate}
          onunauthorized={() => (unauthorized = true)}
        />
      {/if}
    {/if}
    <footer class="copyright">{COPYRIGHT}</footer>
  </div>
{/if}

{#if dialog === 'help'}
  <Dialog title="Keyboard shortcuts" onclose={() => (dialog = null)} wide>
    {#each KEYS as [group, rows]}
      <h3 class="keys-group">{group}</h3>
      <table class="keys">
        <tbody>
          {#each rows as [keys, what]}
            <tr><th scope="row"><kbd>{keys}</kbd></th><td>{what}</td></tr>
          {/each}
        </tbody>
      </table>
    {/each}
    <div class="dialog-actions"><button class="btn" type="button" onclick={() => (dialog = null)}>Close</button></div>
  </Dialog>
{:else if dialog === 'doctor'}
  <DoctorDialog {repo} onclose={() => (dialog = null)} onunauthorized={() => (unauthorized = true)} />
{:else if dialog === 'workspace'}
  <Dialog title="Change workspace folder" onclose={() => (dialog = null)} xl>
    <FolderPicker
      start={meta?.rootPath}
      current={meta?.rootPath}
      onchoose={chooseWorkspace}
      oncancel={() => (dialog = null)}
      onunauthorized={() => (unauthorized = true)}
    />
  </Dialog>
{/if}

<style>
  .app {
    display: grid;
    grid-template-rows: auto minmax(0, 1fr) auto;
    grid-template-columns: minmax(0, 1fr);
    height: 100dvh;
  }
  .copyright {
    padding: 6px 16px 8px;
    border-top: 1px solid var(--hairline);
    color: var(--muted);
    font-size: 12px;
    line-height: 1.4;
    text-align: center;
  }
  .copyright.fixed {
    position: fixed;
    left: 0;
    right: 0;
    bottom: 0;
    background: var(--canvas);
  }
  .skip {
    position: absolute;
    top: 8px;
    left: 8px;
    z-index: 10;
    padding: 8px 12px;
    border-radius: var(--r-md);
    background: var(--ink);
    color: var(--canvas);
    transform: translateY(-200%);
  }
  .skip:focus {
    transform: none;
  }

  .top {
    display: flex;
    align-items: center;
    gap: 16px;
    min-height: 52px;
    padding: 6px 12px 6px 16px;
    border-bottom: 1px solid var(--hairline);
  }
  .brand {
    display: flex;
    flex: none;
    align-items: center;
    gap: 8px;
    border-radius: var(--r-sm);
    text-decoration: none;
  }
  .brand-mark {
    display: inline-flex;
    color: var(--brand);
  }
  .wordmark {
    color: var(--ink);
    font-size: 18px;
    font-weight: 400;
    letter-spacing: -0.02em;
  }
  .wordmark .le {
    color: var(--brand);
  }
  .wordmark .git {
    color: var(--ink);
  }
  .crumbs {
    display: flex;
    flex: 1;
    align-items: center;
    gap: 10px;
    min-width: 0;
  }
  .crumb-link {
    display: inline-flex;
    flex: none;
    align-items: center;
    gap: 2px;
    padding: 4px 8px 4px 4px;
    border-radius: var(--r-sm);
    color: var(--body);
    font-size: 13px;
    font-weight: 500;
    text-decoration: none;
    transition: background-color var(--ease);
  }
  .crumb-link:hover,
  .change-root:hover {
    background: var(--hairline-soft);
    color: var(--ink);
  }
  .change-root {
    display: inline-flex;
    flex: none;
    align-items: center;
    gap: 4px;
    min-height: 30px;
    padding: 0 8px;
    border: 1px solid var(--hairline-strong);
    border-radius: var(--r-sm);
    background: transparent;
    color: var(--body);
    font: 500 13px var(--sans);
    cursor: pointer;
    transition: background-color var(--ease);
  }
  .locked {
    flex: none;
    padding: 0 6px;
    border: 1px solid var(--hairline-strong);
    border-radius: var(--r-xs);
    color: var(--muted);
    font-size: 11px;
  }
  .first-run {
    width: min(760px, 100%);
    margin: 0 auto;
    padding: 40px 16px 24px;
    overflow-y: auto;
  }
  .first-run h1 {
    margin-bottom: 8px;
    color: var(--ink);
    font-size: 26px;
    font-weight: 400;
    letter-spacing: -0.325px;
    line-height: 1.25;
  }
  .first-lead {
    margin-bottom: 20px;
  }
  .repo-name,
  .root {
    min-width: 0;
    overflow: hidden;
    color: var(--ink);
    font-size: 13px;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .root {
    color: var(--body);
  }
  .sync {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    color: var(--body);
    font: 400 12px var(--mono);
  }
  .tools {
    display: flex;
    flex: none;
    gap: 2px;
    margin-left: auto;
  }

  .gate {
    max-width: 520px;
    margin: 20vh auto 0;
    padding: 0 24px;
  }
  .gate h1 {
    margin-bottom: 12px;
    color: var(--ink);
    font-size: 26px;
    font-weight: 400;
    letter-spacing: -0.325px;
    line-height: 1.25;
  }
  .gate code {
    color: var(--ink);
  }

  .keys-group {
    margin: 0 0 4px;
    color: var(--ink);
    font-size: 11px;
    font-weight: 600;
    letter-spacing: 0.88px;
    text-transform: uppercase;
  }
  .keys {
    width: 100%;
    margin-bottom: 20px;
    border-collapse: collapse;
  }
  .keys th,
  .keys td {
    padding: 6px 0;
    border-bottom: 1px solid var(--hairline-soft);
    text-align: left;
    font-weight: 400;
    vertical-align: baseline;
  }
  .keys th {
    width: 38%;
    padding-right: 12px;
  }

  @media (max-width: 899px) {
    .top {
      gap: 8px;
      padding-left: 12px;
    }
    .wordmark,
    .crumb-text,
    .change-text,
    .root {
      display: none;
    }
    .crumb-link,
    .brand,
    .change-root {
      min-width: 44px;
      min-height: 44px;
      justify-content: center;
      padding: 0;
    }
    .first-run {
      padding-top: 24px;
    }
  }
</style>
