<script>
  import { onMount, tick } from 'svelte';
  import Dialog from './Dialog.svelte';
  import DoctorDialog from './DoctorDialog.svelte';
  import FolderPicker from './FolderPicker.svelte';
  import Icon from './Icon.svelte';
  import RepoPicker from './RepoPicker.svelte';
  import RepoView from './RepoView.svelte';
  import SettingsPage from './SettingsPage.svelte';
  import TabBar from './TabBar.svelte';
  import Workspace from './Workspace.svelte';
  import { api, errorText, initToken, openRepoWindow } from './lib/api.js';
  import { droppedFolder } from './lib/drop.js';
  import { cleanMenuState, sendMenuState } from './lib/desktop.js';
  import { APP_ACTIONS, isMenuAction, RECENT_ACTIONS, REPO_ACTIONS, TOGGLES } from './lib/menu.js';
  import { closeTab, openTab, parseRecent, parseTabs, neighbourTab, pushRecent, repoLabel, tabAt, updateTab } from './lib/tabs.js';
  import { cycleTheme, setTheme, theme } from './lib/theme.svelte.js';
  import { togglePref, viewPrefs } from './lib/view-prefs.svelte.js';

  // A link that still carries the token (npm start, or "open in a new window") starts with a fresh set of tabs;
  // sessionStorage copied from the opening window would otherwise bring its tabs along
  const FRESH_LINK = new URL(window.location.href).searchParams.has('t');
  const BLOCKED = 'The browser blocked the new window. Allow pop-ups for this page, then try again.';

  const THEME_ICON = { system: 'desktop', light: 'sun', dark: 'moon' };
  const COPYRIGHT = `Copyright © ${new Date().getFullYear()} Eigerindo Multi Produk Industri, Inc. All rights reserved.`;
  const KEYS = [
    ['Anywhere', [['?', 'Show this list'], ['t', 'Switch theme'], ['r', 'Refresh']]],
    [
      'Tabs',
      [
        ['o', 'Open a repository in a new tab'],
        ['Shift 1 – 9', 'Go to tab 1 – 9'],
        ['← / →, Enter', 'Move between tabs and open one (in the tab bar)'],
        ['Delete', 'Close the focused tab (in the tab bar)'],
      ],
    ],
    [
      'Repositories',
      [
        ['j / k, ↑ / ↓', 'Move in the list'],
        ['Enter / Space', 'Open the repository in a new tab (or go to its tab)'],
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
        ['⌘ / Ctrl click, Shift click, Shift ↑ / ↓', 'Select files to commit only those (Esc clears)'],
        ['a', 'Stage all, or unstage all when nothing is left'],
        ['d', 'Discard a file, drop a stash (asks first)'],
        ['n', 'New stash (in the Stash panel)'],
        ['g', 'Pop the selected stash'],
        ['c', 'Write a commit message'],
        ['Ctrl / ⌘ Enter', 'Commit from the message box'],
        ['h / w', 'Switch to History / Working copy'],
        ['b, New worktree…', 'Add a worktree; the Worktrees view then appears beside History'],
      ],
    ],
    [
      'History',
      [
        ['j / k, ↑ / ↓', 'Move between commits'],
        ['⌘ / Ctrl click, Shift click, Shift ↑ / ↓', 'Select several commits (Esc clears)'],
        ['. or Shift F10', 'Open the actions menu, for the selection when several commits are selected'],
        ['Enter', 'Go to the changed files'],
      ],
    ],
  ];

  let unauthorized = $state(false);
  let meta = $state(null);
  let metaError = $state('');
  let tabState = $state({ tabs: [], active: readRepo() });
  let recent = $state([]);
  let picker = $state(null);
  let pickerStart = $state('list');
  let settingsOpen = $state(readSettings());
  // The part of Settings to scroll to when a menu item or dialog opened it for one thing, such as the SSH keys
  let settingsSection = $state(null);
  let pickerReturnFocus = null;
  let repoStatus = $state(null);
  let dialog = $state(null);
  let repoView = $state();
  let workspace = $state();
  let repoMenu = $state({});
  let sentMenu = '';
  let dragOver = $state(false);
  let dropNote = $state('');

  const repo = $derived(tabState.active);
  const activeTab = $derived(tabState.tabs.find((t) => t.repo === repo));
  const rootName = $derived(meta?.root ? meta.root.split(/[\\/]/).filter(Boolean).pop() ?? meta.root : '');
  const tabsKey = $derived(meta?.rootPath ? `legit-tabs:${meta.rootPath}` : null);
  const recentKey = $derived(meta?.rootPath ? `legit-recent:${meta.rootPath}` : null);

  // What the desktop menu needs to know: which items apply, and the recent repositories it lists
  const menuState = $derived(
    cleanMenuState({
      repoOpen: Boolean(repo) && !settingsOpen && !metaError,
      tabs: tabState.tabs.length,
      recent,
      ...(repo && !settingsOpen ? repoMenu : {}),
    }),
  );

  $effect(() => {
    const text = JSON.stringify(menuState);
    if (text === sentMenu) return;
    sentMenu = text;
    sendMenuState(menuState);
  });

  function readSettings() {
    return new URL(window.location.href).searchParams.has('settings');
  }

  function readRepo() {
    return new URL(window.location.href).searchParams.get('repo');
  }

  // Storage can be unavailable (private windows, blocked site data); tabs then last for this page only
  function readStored(storage, key) {
    try {
      return key ? storage.getItem(key) : null;
    } catch {
      return null;
    }
  }

  function writeStored(storage, key, value) {
    try {
      if (key) storage.setItem(key, value);
    } catch {
      // Same as above: nothing to keep, the page still works
    }
  }

  function loadTabs() {
    const saved = FRESH_LINK ? { tabs: [], active: null } : parseTabs(readStored(sessionStorage, tabsKey));
    const fromUrl = readRepo();
    tabState = fromUrl ? openTab(saved, fromUrl) : { ...saved, active: null };
    recent = parseRecent(readStored(localStorage, recentKey));
  }

  function syncUrl() {
    const url = new URL(window.location.href);
    if (repo) url.searchParams.set('repo', repo);
    else url.searchParams.delete('repo');
    if (settingsOpen) url.searchParams.set('settings', '');
    else url.searchParams.delete('settings');
    if (`${url.pathname}${url.search}` !== `${window.location.pathname}${window.location.search}`) {
      window.history.pushState(null, '', `${url.pathname}${url.search}`);
    }
  }

  function navigate(name) {
    if (name === repo && !settingsOpen) return;
    settingsOpen = false;
    tabState = name ? openTab(tabState, name) : { ...tabState, active: null };
    repoStatus = null;
    syncUrl();
  }

  function closeRepoTab(name) {
    const before = repo;
    tabState = closeTab(tabState, name);
    if (repo !== before) repoStatus = null;
    syncUrl();
  }

  function openSettings(section = null) {
    if (!meta) return;
    settingsSection = section;
    if (settingsOpen) return;
    settingsOpen = true;
    syncUrl();
  }

  function closeSettings() {
    settingsOpen = false;
    settingsSection = null;
    syncUrl();
  }

  function saveTabState(name, state) {
    const tab = tabState.tabs.find((t) => t.repo === name);
    if (!tab || (tab.mode === state.mode && tab.draft === state.draft)) return;
    tabState = updateTab(tabState, name, state);
  }

  function openPicker(target, start = 'list') {
    if (!meta?.root) return;
    pickerStart = start;
    pickerReturnFocus = document.activeElement;
    recent = parseRecent(readStored(localStorage, recentKey));
    picker = target;
  }

  // The picker is removed from the DOM rather than closed, so focus is put back by hand
  async function closePicker() {
    const back = pickerReturnFocus;
    picker = null;
    pickerReturnFocus = null;
    await tick();
    if (back instanceof HTMLElement && back.isConnected && !document.activeElement?.closest('main, .repo-view')) back.focus();
  }

  function chooseFromPicker(name, { inWindow }) {
    if (inWindow) {
      if (!openRepoWindow(name)) return BLOCKED;
      closePicker();
      return null;
    }
    picker = null;
    pickerReturnFocus = null;
    navigate(name);
    return null;
  }

  function clearRecent() {
    recent = [];
    writeStored(localStorage, recentKey, '[]');
  }

  $effect(() => {
    writeStored(sessionStorage, tabsKey, JSON.stringify(tabState));
  });

  // Recent is shared by every window of this workspace, so merge with what the others wrote
  $effect(() => {
    if (!repo || !recentKey) return;
    const next = pushRecent(parseRecent(readStored(localStorage, recentKey)), repo);
    writeStored(localStorage, recentKey, JSON.stringify(next));
    recent = next;
  });

  async function refresh() {
    if (settingsOpen) meta = await api.meta();
    else (repo ? repoView : workspace)?.refresh();
  }

  function skipToContent(event) {
    event.preventDefault();
    document.getElementById(settingsOpen ? 'settings-title' : repo ? 'list-files' : 'list-repos')?.focus();
  }

  function onWindowKey(event) {
    if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
    if (dialog || document.querySelector('dialog[open]')) return;
    if (event.target instanceof HTMLElement && event.target.matches('input, textarea, select')) return;
    // event.code, because Shift turns the digit into "!", "@", … depending on the keyboard layout
    const digit = /^Digit([1-9])$/.exec(event.code);
    if (event.shiftKey && digit) {
      const target = tabAt(tabState, Number(digit[1]));
      if (!target) return;
      navigate(target);
    } else if (event.key === '?') dialog = 'help';
    else if (event.key === 't') cycleTheme();
    else if (event.key === 'o' && meta?.root) openPicker('tab');
    else return;
    event.preventDefault();
  }

  // FolderPicker shows the error when this throws
  async function chooseWorkspace(path) {
    await api.setWorkspace(path);
    meta = await api.meta();
    dialog = null;
    const keepSettings = settingsOpen;
    if (repo) navigate(null);
    loadTabs();
    settingsOpen = keepSettings;
    syncUrl();
    workspace?.refresh();
  }

  $effect(() => {
    const branch = repoStatus?.branch === '(detached)' ? 'detached HEAD' : repoStatus?.branch;
    if (settingsOpen) document.title = 'Settings · Legit';
    else if (repo) document.title = `${repoLabel(repo, rootName)}${branch ? ` · ${branch}` : ''} · Legit`;
    else document.title = meta && !meta.root ? 'Choose workspace · Legit' : 'Repositories · Legit';
  });

  const firstRun = $derived(Boolean(meta) && !meta.root);

  // The desktop app reports a dropped folder with its path; a browser never tells a page where a dropped folder is
  async function onFolderDrop(event) {
    dragOver = false;
    if (!firstRun) return;
    const dropped = droppedFolder(event.detail);
    if (!dropped) return;
    dropNote = '';
    try {
      await chooseWorkspace(dropped.path);
    } catch (error) {
      dropNote = errorText(error);
    }
  }

  function onBrowserDrop(event) {
    event.preventDefault();
    dragOver = false;
    dropNote = 'A browser does not tell Legit where a dropped folder is. Use Scan a directory instead.';
  }

  // The desktop app's menu bar sends one of the fixed action names; anything else is ignored
  function onMenuAction(event) {
    const action = event.detail;
    if (!isMenuAction(action) || dialog || document.querySelector('dialog[open]')) return;
    if (APP_ACTIONS.has(action)) {
      if (action === 'new') openPicker('tab', 'clone');
      else if (action === 'open') openPicker('tab');
      else if (action === 'close-tab' && repo && !settingsOpen) closeRepoTab(repo);
      else if (action === 'show-repositories') navigate(null);
      else if (action === 'clear-recent') clearRecent();
      else if (action === 'show-hosted') openPicker('tab', 'hosted');
      else if (action === 'ssh-keys') openSettings('ssh');
      else if (RECENT_ACTIONS.includes(action)) {
        // The name comes from the list this page sent, so a stale click cannot open something else
        const name = menuState.recent[RECENT_ACTIONS.indexOf(action)];
        if (name) navigate(name);
      }
      else if (action === 'prev-tab' || action === 'next-tab') {
        const target = neighbourTab(tabState, action === 'next-tab' ? 1 : -1);
        if (target) navigate(target);
      } else if (action === 'move-tab' && repo && !settingsOpen) {
        // The tab leaves this window only once the new one is open
        if (openRepoWindow(repo)) closeRepoTab(repo);
        else dialog = null;
      } else if (action === 'help') dialog = 'help';
      else if (Object.hasOwn(TOGGLES, action)) togglePref(TOGGLES[action]);
      else if (action.startsWith('theme-')) setTheme(action.slice('theme-'.length));
    } else if (REPO_ACTIONS.has(action) && repo && !settingsOpen) {
      repoView?.menuAction(action);
    }
  }

  // The desktop app's menu (Legit › Settings… / File › Settings…) sends this; the page gets no other way in
  onMount(() => {
    const open = () => openSettings();
    const over = () => (dragOver = firstRun);
    const leave = () => (dragOver = false);
    window.addEventListener('legit:open-settings', open);
    window.addEventListener('legit:menu', onMenuAction);
    window.addEventListener('legit:drop', onFolderDrop);
    window.addEventListener('legit:drag-enter', over);
    window.addEventListener('legit:drag-leave', leave);
    return () => {
      window.removeEventListener('legit:open-settings', open);
      window.removeEventListener('legit:menu', onMenuAction);
      window.removeEventListener('legit:drop', onFolderDrop);
      window.removeEventListener('legit:drag-enter', over);
      window.removeEventListener('legit:drag-leave', leave);
    };
  });

  onMount(async () => {
    if (!initToken()) {
      unauthorized = true;
      return;
    }
    try {
      meta = await api.meta();
      loadTabs();
    } catch (error) {
      if (error.status === 401) unauthorized = true;
      else metaError = errorText(error);
    }
  });
</script>

<svelte:window
  onkeydown={onWindowKey}
  onpopstate={() => {
    const fromUrl = readRepo();
    tabState = fromUrl ? openTab(tabState, fromUrl) : { ...tabState, active: null };
    settingsOpen = readSettings();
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
        <button class="icon-btn" type="button" onclick={openSettings} aria-label="Settings" aria-pressed={settingsOpen} title="Settings">
          <Icon name="gear" />
        </button>
        <button class="icon-btn" type="button" onclick={() => (dialog = 'help')} aria-label="Keyboard shortcuts" aria-keyshortcuts="?" title="Shortcuts (?)">
          <Icon name="question" />
        </button>
      </div>
    </header>

    <div class="tabs-row">
      {#if meta?.root && !metaError && viewPrefs.tabBar}
        <TabBar
          tabs={tabState.tabs}
          active={settingsOpen ? null : repo}
          {rootName}
          onactivate={navigate}
          onclose={closeRepoTab}
          onnew={() => openPicker('tab')}
          onnewwindow={() => openPicker('window')}
        />
      {/if}
    </div>

    {#if metaError}
      <main class="gate">
        <h1>Legit could not start</h1>
        <p role="alert">{metaError}</p>
      </main>
    {:else if meta && settingsOpen}
      <SettingsPage {meta} section={settingsSection} onclose={closeSettings} onchangeworkspace={() => (dialog = 'workspace')} onshortcuts={() => (dialog = 'help')} />
    {:else if meta && !meta.root}
      <main class="first-run" id="main">
        <h1>Choose your workspace folder</h1>
        <p class="first-lead">
          Legit lists the git repositories inside this folder and clones new ones into it. Pick the folder where you keep your projects; you can
          change it later.
        </p>
        <!-- svelte-ignore a11y_no_static_element_interactions -->
        <div
          class="dropzone"
          class:over={dragOver}
          ondragover={(e) => (e.preventDefault(), (dragOver = true))}
          ondragleave={() => (dragOver = false)}
          ondrop={onBrowserDrop}
        >
          <span class="drop-icon" aria-hidden="true"><Icon name="folder-open" size={40} /></span>
          <p class="drop-text">Drag and drop a folder or</p>
          <button class="btn" type="button" onclick={() => (dialog = 'workspace')}>Scan a directory</button>
        </div>
        {#if dropNote}<p class="drop-note" role="alert">{dropNote}</p>{/if}
      </main>
    {:else if meta}
      {#if repo}
        {#key repo}
          <RepoView
            bind:this={repoView}
            {repo}
            initialMode={activeTab?.mode}
            initialDraft={activeTab?.draft}
            onstatus={(s) => (repoStatus = s)}
            ontabstate={saveTabState}
            onunauthorized={() => (unauthorized = true)}
            onclose={() => closeRepoTab(repo)}
            ondoctor={() => (dialog = 'doctor')}
            onopentab={navigate}
            onopenwindow={(name) => (openRepoWindow(name) ? null : BLOCKED)}
            onclosetab={closeRepoTab}
            onmenustate={(state) => (repoMenu = state)}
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
    <footer class="copyright">{meta ? `Legit ${meta.version} · ` : ''}{COPYRIGHT}</footer>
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
  <DoctorDialog {repo} onsshkeys={() => ((dialog = null), openSettings('ssh'))} onclose={() => (dialog = null)} onunauthorized={() => (unauthorized = true)} />
{:else if dialog === 'workspace'}
  <Dialog title={firstRun ? 'Choose your workspace folder' : 'Change workspace folder'} onclose={() => (dialog = null)} xl>
    <FolderPicker
      start={meta?.rootPath}
      current={meta?.rootPath}
      onchoose={chooseWorkspace}
      oncancel={() => (dialog = null)}
      onunauthorized={() => (unauthorized = true)}
    />
  </Dialog>
{/if}

{#if picker}
  <RepoPicker
    target={picker}
    startOn={pickerStart}
    openRepos={tabState.tabs.map((t) => t.repo)}
    {recent}
    {rootName}
    root={meta?.root}
    protocols={meta?.protocols}
    onchoose={chooseFromPicker}
    onclearrecent={clearRecent}
    onclose={closePicker}
    onunauthorized={() => (unauthorized = true)}
  />
{/if}

<style>
  .app {
    display: grid;
    grid-template-rows: auto auto minmax(0, 1fr) auto;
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
  .dropzone {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: center;
    gap: 12px 16px;
    margin-top: 24px;
    padding: 48px 24px;
    border: 1.5px dashed var(--hairline-strong);
    border-radius: var(--r-lg);
    color: var(--muted);
    transition:
      border-color var(--ease),
      background-color var(--ease);
  }
  .dropzone.over {
    border-color: var(--ink);
    background: var(--canvas-soft);
  }
  .drop-icon {
    display: inline-flex;
    color: var(--hairline-strong);
  }
  .drop-text {
    color: var(--muted);
    font-size: 16px;
  }
  .drop-note {
    margin-top: 12px;
    color: var(--error-text);
    font-size: 13px;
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
  .root {
    min-width: 0;
    overflow: hidden;
    color: var(--body);
    font-size: 13px;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .tabs-row {
    min-width: 0;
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
