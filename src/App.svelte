<script>
  import { onMount, tick, untrack } from 'svelte';
  import Dialog from './Dialog.svelte';
  import DiffView from './DiffView.svelte';
  import Icon from './Icon.svelte';
  import Panel from './Panel.svelte';
  import { api, errorText, initToken } from './lib/api.js';
  import { cycleTheme, theme } from './lib/theme.svelte.js';

  const PANELS = [
    ['files', 'Files'],
    ['branches', 'Branches'],
    ['commits', 'Commits'],
    ['stashes', 'Stash'],
  ];
  const STATUS_NAMES = {
    M: 'modified',
    A: 'added',
    D: 'deleted',
    R: 'renamed',
    C: 'copied',
    T: 'type changed',
    U: 'conflict',
    '?': 'untracked',
  };
  const HINTS = {
    files: [['space', 'stage / unstage'], ['a', 'stage all'], ['d', 'discard'], ['c', 'commit message']],
    branches: [['space', 'checkout'], ['n', 'new branch']],
    commits: [],
    stashes: [['n', 'stash changes'], ['g', 'pop'], ['d', 'drop']],
  };
  const GLOBAL_HINTS = [['1-4', 'panels'], ['r', 'refresh'], ['t', 'theme'], ['?', 'help']];
  const THEME_ICON = { system: 'desktop', light: 'sun', dark: 'moon' };

  let unauthorized = $state(false);
  let ready = $state(false);
  let repoName = $state('');
  let status = $state(null);
  let branches = $state([]);
  let commits = $state([]);
  let stashes = $state([]);
  let panel = $state('files');
  let view = $state('files');
  let cursor = $state({ files: 0, branches: 0, commits: 0, stashes: 0 });
  let diff = $state({ title: '', sub: '', text: '', truncated: false, loading: false, error: '' });
  let message = $state('');
  let busy = $state(false);
  let notice = $state({ kind: 'ok', text: '' });
  let dialog = $state(null);
  let messageField = $state();
  let diffSeq = 0;
  let noticeTimer;

  const files = $derived(status?.files ?? []);
  const staged = $derived(files.filter((f) => f.index !== '.' && !f.conflict));
  const unstaged = $derived(files.filter((f) => f.worktree !== '.' || f.untracked || f.conflict));
  const fileItems = $derived([
    ...staged.map((file) => ({ key: `s:${file.path}`, group: 'Staged', area: 'staged', file })),
    ...unstaged.map((file) => ({
      key: `u:${file.path}`,
      group: 'Unstaged',
      area: file.untracked ? 'untracked' : 'unstaged',
      file,
    })),
  ]);
  const branchItems = $derived(branches.map((b) => ({ ...b, key: b.name })));
  const commitItems = $derived(commits.map((c) => ({ ...c, key: c.hash })));
  const stashItems = $derived(stashes.map((s) => ({ ...s, key: s.ref })));
  const canCommit = $derived(staged.length > 0 && message.trim() !== '' && !busy);
  const hints = $derived([...HINTS[panel], ...GLOBAL_HINTS]);
  const selectedFile = $derived(fileItems[cursor.files]);

  const current = $derived.by(() => {
    if (panel === 'files') {
      const item = fileItems[cursor.files];
      return item && { title: item.file.path, sub: item.area, load: () => api.diff(item.file.path, item.area) };
    }
    if (panel === 'branches') {
      const branch = branches[cursor.branches];
      return branch && { title: branch.name, sub: 'branch tip', load: () => api.commitDiff(branch.short) };
    }
    if (panel === 'commits') {
      const commit = commits[cursor.commits];
      return commit && { title: commit.subject, sub: commit.short, load: () => api.commitDiff(commit.hash) };
    }
    const stash = stashes[cursor.stashes];
    return stash && { title: stash.subject, sub: stash.ref, load: () => api.stashDiff(stash.ref) };
  });

  $effect(() => {
    const target = current;
    untrack(() => loadDiff(target));
  });

  $effect(() => {
    document.title = repoName ? `${repoName} · lazygit-ui` : 'lazygit-ui';
  });

  async function loadDiff(target) {
    const seq = ++diffSeq;
    if (!target) {
      diff = { title: '', sub: '', text: '', truncated: false, loading: false, error: '' };
      return;
    }
    diff.title = target.title;
    diff.sub = target.sub;
    diff.loading = true;
    diff.error = '';
    try {
      const result = await target.load();
      if (seq === diffSeq) diff = { title: target.title, sub: target.sub, ...result, loading: false, error: '' };
    } catch (error) {
      if (seq === diffSeq) diff = { ...diff, text: '', loading: false, error: errorText(error) };
    }
  }

  function say(kind, text) {
    clearTimeout(noticeTimer);
    notice = { kind, text };
    if (kind === 'ok') noticeTimer = setTimeout(() => (notice = { kind: 'ok', text: '' }), 4000);
  }

  async function refresh() {
    try {
      [status, branches, commits, stashes] = await Promise.all([
        api.status(),
        api.branches(),
        api.log(),
        api.stashes(),
      ]);
      cursor.files = Math.min(cursor.files, Math.max(fileItems.length - 1, 0));
      cursor.branches = Math.min(cursor.branches, Math.max(branches.length - 1, 0));
      cursor.commits = Math.min(cursor.commits, Math.max(commits.length - 1, 0));
      cursor.stashes = Math.min(cursor.stashes, Math.max(stashes.length - 1, 0));
    } catch (error) {
      if (error.status === 401) unauthorized = true;
      else say('error', errorText(error));
    }
  }

  async function act(work, success) {
    if (busy) return;
    busy = true;
    try {
      await work();
      if (success) say('ok', success);
    } catch (error) {
      say('error', errorText(error));
    } finally {
      busy = false;
      await refresh();
    }
  }

  function toggleStage(item) {
    if (!item) return;
    const { path } = item.file;
    if (item.area === 'staged') act(() => api.unstage([path]));
    else act(() => api.stage([path]));
  }

  function stageAll() {
    if (unstaged.length > 0) act(() => api.stage(unstaged.map((f) => f.path)), 'Staged all changes');
    else if (staged.length > 0) act(() => api.unstage(staged.map((f) => f.path)), 'Unstaged all changes');
  }

  function discard(item) {
    if (!item || item.area === 'staged') {
      if (item) say('error', 'Unstage this file first, then discard it.');
      return;
    }
    const { path, untracked } = item.file;
    dialog = {
      type: 'confirm',
      title: 'Discard changes?',
      text: untracked
        ? `${path} is untracked and will be deleted from disk. This cannot be undone.`
        : `Your edits to ${path} will be lost. This cannot be undone.`,
      confirmLabel: 'Discard',
      onconfirm: () => act(() => api.discard([path], untracked), `Discarded ${path}`),
    };
  }

  function commit() {
    if (!canCommit) return;
    act(async () => {
      await api.commit(message);
      message = '';
    }, 'Committed');
  }

  function checkout(item) {
    if (!item || item.current) return;
    act(() => api.checkout(item.name), `Switched to ${item.name}`);
  }

  function newBranch() {
    dialog = {
      type: 'prompt',
      title: 'New branch',
      label: 'Branch name',
      placeholder: 'feature/short-name',
      value: '',
      required: true,
      submitLabel: 'Create branch',
      onsubmit: (name) => act(() => api.createBranch(name), `Created ${name}`),
    };
  }

  function stashPush() {
    dialog = {
      type: 'prompt',
      title: 'Stash changes',
      label: 'Message (optional)',
      placeholder: 'work in progress',
      value: '',
      required: false,
      submitLabel: 'Stash',
      onsubmit: (text) => act(() => api.stashPush(text), 'Stashed changes'),
    };
  }

  function stashPop(item) {
    if (item) act(() => api.stashPop(item.ref), `Applied ${item.ref}`);
  }

  function stashDrop(item) {
    if (!item) return;
    dialog = {
      type: 'confirm',
      title: 'Drop stash?',
      text: `${item.ref} (${item.subject}) will be deleted. This cannot be undone.`,
      confirmLabel: 'Drop stash',
      onconfirm: () => act(() => api.stashDrop(item.ref), `Dropped ${item.ref}`),
    };
  }

  async function focusPanel(id) {
    view = id;
    await tick();
    document.getElementById(`list-${id}`)?.focus();
  }

  function onPanelFocus(id) {
    panel = id;
    view = id;
  }

  function onWindowKey(event) {
    if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || dialog) return;
    const target = event.target;
    if (target instanceof HTMLElement && target.matches('input, textarea, select')) return;
    const index = Number(event.key) - 1;
    if (index >= 0 && index < PANELS.length) focusPanel(PANELS[index][0]);
    else if (event.key === 'r') refresh();
    else if (event.key === 't') cycleTheme();
    else if (event.key === 'c') messageField?.focus();
    else if (event.key === '?') dialog = { type: 'help', title: 'Keyboard shortcuts' };
    else return;
    event.preventDefault();
  }

  function onMessageKey(event) {
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      commit();
    } else if (event.key === 'Escape') {
      document.getElementById('list-files')?.focus();
    }
  }

  function submitPrompt(event) {
    event.preventDefault();
    const { onsubmit, value, required } = dialog;
    const text = value.trim();
    if (required && text === '') return;
    dialog = null;
    onsubmit(text);
  }

  function confirmDialog() {
    const { onconfirm } = dialog;
    dialog = null;
    onconfirm();
  }

  function statusLetter(item) {
    if (item.area === 'staged') return item.file.index;
    if (item.file.untracked) return '?';
    return item.file.conflict ? 'U' : item.file.worktree;
  }

  function splitPath(path) {
    const slash = path.lastIndexOf('/');
    return slash < 0 ? ['', path] : [path.slice(0, slash + 1), path.slice(slash + 1)];
  }

  onMount(async () => {
    if (!initToken()) {
      unauthorized = true;
      return;
    }
    try {
      repoName = (await api.meta()).name;
    } catch (error) {
      if (error.status === 401) unauthorized = true;
      else say('error', errorText(error));
      return;
    }
    await refresh();
    ready = true;
    await tick();
    document.getElementById('list-files')?.focus();
  });
</script>

<svelte:window onkeydown={onWindowKey} onfocus={() => !busy && ready && refresh()} />

{#if unauthorized}
  <main class="gate">
    <h1>Open lazygit-ui from its link</h1>
    <p>
      This page needs the session token that the server prints in your terminal (or in <code>docker compose logs</code>) when it
      starts. Open that full link, which ends in <code>/?t=…</code>.
    </p>
  </main>
{:else}
  <div class="app" data-view={view}>
    <a class="skip" href="#list-files" onclick={(e) => (e.preventDefault(), focusPanel('files'))}>Skip to files</a>
    <header class="top">
      <div class="brand">
        <span class="brand-mark"><Icon name="git-branch" size={20} /></span>
        <span class="wordmark">lazygit-ui</span>
      </div>
      {#if repoName}
        <div class="repo">
          <code class="repo-name" title={repoName}>{repoName}</code>
          {#if status}
            <code class="chip">{status.branch === '(detached)' ? 'detached HEAD' : status.branch}</code>
            {#if status.ahead > 0}
              <span class="sync"><Icon name="arrow-up" size={14} />{status.ahead}<span class="sr-only"> commits ahead of upstream</span></span>
            {/if}
            {#if status.behind > 0}
              <span class="sync"><Icon name="arrow-down" size={14} />{status.behind}<span class="sr-only"> commits behind upstream</span></span>
            {/if}
          {/if}
        </div>
      {/if}
      <div class="tools">
        <button class="icon-btn" type="button" onclick={refresh} aria-label="Refresh" aria-keyshortcuts="r" title="Refresh (r)">
          <Icon name="arrow-clockwise" />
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
        <button
          class="icon-btn"
          type="button"
          onclick={() => (dialog = { type: 'help', title: 'Keyboard shortcuts' })}
          aria-label="Keyboard shortcuts"
          aria-keyshortcuts="?"
          title="Shortcuts (?)"
        >
          <Icon name="question" />
        </button>
      </div>
    </header>

    <nav class="tabs" aria-label="Views">
      {#each [...PANELS, ['diff', 'Diff']] as [id, label]}
        <button type="button" class="tab" aria-current={view === id ? 'page' : undefined} onclick={() => (id === 'diff' ? (view = 'diff') : focusPanel(id))}>
          {label}
        </button>
      {/each}
    </nav>

    <div class="body">
      <div class="side">
        <Panel
          id="files"
          title="Files"
          items={fileItems}
          cursor={cursor.files}
          empty={ready ? 'Working tree clean.' : 'Loading…'}
          onmove={(i) => (cursor.files = i)}
          onactivate={toggleStage}
          onfocus={onPanelFocus}
          keys={{ ' ': toggleStage, Enter: toggleStage, a: stageAll, d: discard }}
        >
          {#snippet actions()}
            <button
              class="icon-btn"
              type="button"
              disabled={!selectedFile || busy}
              onclick={() => toggleStage(selectedFile)}
              aria-label={selectedFile?.area === 'staged' ? 'Unstage selected file' : 'Stage selected file'}
              aria-keyshortcuts="Space"
              title={selectedFile?.area === 'staged' ? 'Unstage (space)' : 'Stage (space)'}
            >
              <Icon name={selectedFile?.area === 'staged' ? 'minus' : 'plus'} />
            </button>
            <button
              class="icon-btn"
              type="button"
              disabled={fileItems.length === 0 || busy}
              onclick={stageAll}
              aria-label={unstaged.length > 0 ? 'Stage all changes' : 'Unstage all changes'}
              aria-keyshortcuts="a"
              title={unstaged.length > 0 ? 'Stage all (a)' : 'Unstage all (a)'}
            >
              <Icon name="list-plus" />
            </button>
            <button
              class="icon-btn"
              type="button"
              disabled={!selectedFile || selectedFile.area === 'staged' || busy}
              onclick={() => discard(selectedFile)}
              aria-label="Discard changes to selected file"
              aria-keyshortcuts="d"
              title="Discard (d)"
            >
              <Icon name="trash" />
            </button>
          {/snippet}
          {#snippet row(item)}
            {@const letter = statusLetter(item)}
            {@const [dir, name] = splitPath(item.file.path)}
            <span class="st st-{letter === '?' ? 'untracked' : letter}" aria-hidden="true">{letter}</span>
            <span class="path" title={item.file.path}><span class="dir">{dir}</span><span class="name">{name}</span></span>
            <span class="sr-only">{STATUS_NAMES[letter] ?? letter}{item.area === 'untracked' ? '' : `, ${item.area}`}</span>
          {/snippet}
        </Panel>

        <Panel
          id="branches"
          title="Branches"
          items={branchItems}
          cursor={cursor.branches}
          empty={ready ? 'No branches yet.' : 'Loading…'}
          onmove={(i) => (cursor.branches = i)}
          onactivate={checkout}
          onfocus={onPanelFocus}
          keys={{ ' ': checkout, Enter: checkout, n: newBranch }}
        >
          {#snippet actions()}
            <button
              class="icon-btn"
              type="button"
              disabled={!branchItems[cursor.branches] || branchItems[cursor.branches].current || busy}
              onclick={() => checkout(branchItems[cursor.branches])}
              aria-label="Check out selected branch"
              aria-keyshortcuts="Space"
              title="Checkout (space)"
            >
              <Icon name="check" />
            </button>
            <button class="icon-btn" type="button" disabled={busy} onclick={newBranch} aria-label="New branch" aria-keyshortcuts="n" title="New branch (n)">
              <Icon name="plus" />
            </button>
          {/snippet}
          {#snippet row(item)}
            <span class="current-mark" aria-hidden="true">{#if item.current}<Icon name="check" size={14} />{/if}</span>
            <code class="branch" class:is-current={item.current}>{item.name}</code>
            {#if item.track}<span class="track">{item.track}</span>{/if}
            <span class="when">{item.date}</span>
            {#if item.current}<span class="sr-only">current branch</span>{/if}
          {/snippet}
        </Panel>

        <Panel
          id="commits"
          title="Commits"
          items={commitItems}
          cursor={cursor.commits}
          empty={ready ? 'No commits yet.' : 'Loading…'}
          onmove={(i) => (cursor.commits = i)}
          onfocus={onPanelFocus}
        >
          {#snippet row(item)}
            <code class="hash">{item.short}</code>
            <span class="commit-text">
              <span class="subject">{item.subject}</span>
              <span class="meta">{item.author} · {item.date}</span>
            </span>
            {#each item.refs.slice(0, 1) as ref}<span class="ref">{ref.replace('HEAD -> ', '')}</span>{/each}
          {/snippet}
        </Panel>

        <Panel
          id="stashes"
          title="Stash"
          items={stashItems}
          cursor={cursor.stashes}
          empty={ready ? 'No stashes.' : 'Loading…'}
          onmove={(i) => (cursor.stashes = i)}
          onactivate={stashPop}
          onfocus={onPanelFocus}
          keys={{ n: stashPush, g: stashPop, d: stashDrop }}
        >
          {#snippet actions()}
            <button class="icon-btn" type="button" disabled={busy} onclick={stashPush} aria-label="Stash changes" aria-keyshortcuts="n" title="Stash changes (n)">
              <Icon name="plus" />
            </button>
            <button
              class="icon-btn"
              type="button"
              disabled={!stashItems[cursor.stashes] || busy}
              onclick={() => stashPop(stashItems[cursor.stashes])}
              aria-label="Apply and remove selected stash"
              aria-keyshortcuts="g"
              title="Pop (g)"
            >
              <Icon name="arrow-undo" />
            </button>
            <button
              class="icon-btn"
              type="button"
              disabled={!stashItems[cursor.stashes] || busy}
              onclick={() => stashDrop(stashItems[cursor.stashes])}
              aria-label="Drop selected stash"
              aria-keyshortcuts="d"
              title="Drop (d)"
            >
              <Icon name="trash" />
            </button>
          {/snippet}
          {#snippet row(item)}
            <code class="hash">{item.ref}</code>
            <span class="commit-text">
              <span class="subject">{item.subject}</span>
              <span class="meta">{item.date}</span>
            </span>
          {/snippet}
        </Panel>
      </div>

      <section class="main" aria-label="Changes and commit">
        <DiffView title={diff.title} sub={diff.sub} text={diff.text} truncated={diff.truncated} loading={diff.loading} error={diff.error} />
        <form class="commit" onsubmit={(e) => (e.preventDefault(), commit())}>
          <label for="commit-message">Commit message</label>
          <textarea
            id="commit-message"
            bind:this={messageField}
            bind:value={message}
            rows="3"
            maxlength="20000"
            placeholder="Summarize the change"
            aria-keyshortcuts="c"
            onkeydown={onMessageKey}
          ></textarea>
          <div class="commit-row">
            <p class="commit-hint">
              {staged.length} staged{#if status?.branch}{' '}on <code>{status.branch}</code>{/if}
              <span class="hide-narrow"> · <kbd>Ctrl / ⌘ Enter</kbd> to commit</span>
            </p>
            <button class="btn primary" type="submit" disabled={!canCommit} aria-busy={busy}>Commit</button>
          </div>
        </form>
      </section>
    </div>

    <footer class="statusbar">
      <p class="notice" class:error={notice.kind === 'error'} role="status" aria-live="polite">{notice.text}</p>
      <ul class="hints" aria-label="Shortcuts for this panel">
        {#each hints as [key, label]}
          <li><kbd>{key}</kbd> {label}</li>
        {/each}
      </ul>
    </footer>
  </div>
{/if}

{#if dialog}
  <Dialog title={dialog.title} onclose={() => (dialog = null)}>
    {#if dialog.type === 'help'}
      <table class="keys">
        <tbody>
          {#each [['j / k, ↑ / ↓', 'Move in a list'], ['1 – 4', 'Focus Files, Branches, Commits, Stash'], ['Space', 'Stage / unstage a file, check out a branch'], ['a', 'Stage all, or unstage all when nothing is left'], ['d', 'Discard a file, drop a stash (asks first)'], ['n', 'New branch or new stash'], ['g', 'Pop the selected stash'], ['c', 'Write a commit message'], ['Ctrl / ⌘ Enter', 'Commit from the message box'], ['r', 'Refresh'], ['t', 'Switch theme'], ['?', 'Show this list']] as [keys, what]}
            <tr><th scope="row"><kbd>{keys}</kbd></th><td>{what}</td></tr>
          {/each}
        </tbody>
      </table>
      <div class="dialog-actions"><button class="btn" type="button" onclick={() => (dialog = null)}>Close</button></div>
    {:else if dialog.type === 'confirm'}
      <p class="dialog-text">{dialog.text}</p>
      <div class="dialog-actions">
        <button class="btn" type="button" onclick={() => (dialog = null)}>Cancel</button>
        <button class="btn danger" type="button" onclick={confirmDialog}>{dialog.confirmLabel}</button>
      </div>
    {:else}
      <form onsubmit={submitPrompt}>
        <label class="field-label" for="prompt-input">{dialog.label}</label>
        <input
          id="prompt-input"
          class="field"
          type="text"
          bind:value={dialog.value}
          placeholder={dialog.placeholder}
          required={dialog.required}
          maxlength="200"
          autocomplete="off"
          autocapitalize="off"
          spellcheck="false"
        />
        <div class="dialog-actions">
          <button class="btn" type="button" onclick={() => (dialog = null)}>Cancel</button>
          <button class="btn primary" type="submit">{dialog.submitLabel}</button>
        </div>
      </form>
    {/if}
  </Dialog>
{/if}

<style>
  .app {
    display: grid;
    grid-template-rows: auto minmax(0, 1fr) auto;
    height: 100dvh;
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
    align-items: center;
    gap: 8px;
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
  .repo {
    display: flex;
    flex: 1;
    align-items: center;
    gap: 10px;
    min-width: 0;
  }
  .repo-name {
    min-width: 0;
    overflow: hidden;
    color: var(--ink);
    font-size: 13px;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .chip {
    flex: none;
    max-width: 240px;
    overflow: hidden;
    padding: 2px 8px;
    border: 1px solid var(--hairline-strong);
    border-radius: var(--r-xs);
    color: var(--ink);
    font-size: 12px;
    text-overflow: ellipsis;
    white-space: nowrap;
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
    gap: 2px;
    margin-left: auto;
  }

  .tabs {
    display: none;
  }

  .body {
    display: grid;
    grid-template-columns: minmax(300px, 380px) minmax(0, 1fr);
    gap: 12px;
    min-height: 0;
    padding: 12px;
  }
  .side {
    display: grid;
    grid-template-rows: minmax(0, 4fr) minmax(0, 2fr) minmax(0, 3fr) minmax(0, 2fr);
    gap: 12px;
    min-height: 0;
  }
  .main {
    display: flex;
    flex-direction: column;
    min-height: 0;
    border: 1px solid var(--hairline);
    border-radius: var(--r-lg);
    background: var(--card);
    overflow: hidden;
  }

  .commit {
    display: grid;
    gap: 8px;
    padding: 12px 16px 16px;
    border-top: 1px solid var(--hairline);
  }
  .commit label,
  .field-label {
    color: var(--ink);
    font-size: 12px;
    font-weight: 600;
  }
  textarea,
  .field {
    width: 100%;
    padding: 10px 12px;
    border: 1px solid var(--control-border);
    border-radius: var(--r-md);
    background: var(--card);
    color: var(--ink);
  }
  textarea {
    resize: vertical;
    min-height: 72px;
    max-height: 240px;
  }
  .field {
    margin: 6px 0 20px;
    height: 44px;
  }
  textarea::placeholder,
  .field::placeholder {
    color: var(--muted);
  }
  .commit-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
  }
  .commit-hint {
    color: var(--muted);
    font-size: 13px;
  }
  .commit-hint code {
    color: var(--ink);
    font-size: 12px;
  }

  .statusbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
    min-height: 36px;
    padding: 4px 16px;
    border-top: 1px solid var(--hairline);
    font-size: 12px;
  }
  .notice {
    min-width: 0;
    color: var(--success-text);
    font-weight: 500;
  }
  .notice.error {
    color: var(--error-text);
  }
  .hints {
    display: flex;
    flex-wrap: wrap;
    justify-content: flex-end;
    gap: 4px 16px;
    margin: 0;
    padding: 0;
    color: var(--muted);
    list-style: none;
  }

  .st {
    flex: none;
    width: 16px;
    color: var(--body);
    font: 500 12px var(--mono);
    text-align: center;
  }
  .st-A {
    color: var(--success-text);
  }
  .st-D,
  .st-U {
    color: var(--error-text);
  }
  .st-untracked {
    color: var(--muted);
  }
  .path {
    min-width: 0;
    overflow-wrap: anywhere;
    font: 400 13px var(--mono);
    font-variant-ligatures: none;
  }
  .dir {
    color: var(--muted);
  }
  .name {
    color: var(--ink);
  }
  .current-mark {
    display: inline-flex;
    flex: none;
    width: 14px;
    color: var(--ink);
  }
  .branch {
    min-width: 0;
    overflow: hidden;
    color: var(--body);
    font-size: 13px;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .branch.is-current {
    color: var(--ink);
    font-weight: 500;
  }
  .track,
  .when,
  .meta {
    color: var(--muted);
    font-size: 12px;
  }
  .when {
    margin-left: auto;
    flex: none;
  }
  .hash {
    flex: none;
    color: var(--muted);
    font-size: 12px;
  }
  .commit-text {
    display: flex;
    flex: 1;
    flex-direction: column;
    min-width: 0;
  }
  .subject {
    overflow: hidden;
    color: var(--ink);
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .meta {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .ref {
    flex: none;
    max-width: 110px;
    overflow: hidden;
    padding: 0 6px;
    border: 1px solid var(--hairline-strong);
    border-radius: var(--r-xs);
    color: var(--body);
    font: 400 11px var(--mono);
    text-overflow: ellipsis;
    white-space: nowrap;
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
  .dialog-text {
    margin-bottom: 20px;
    overflow-wrap: anywhere;
  }
  .dialog-actions {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
  }

  @media (max-width: 899px) {
    .tabs {
      display: flex;
      gap: 4px;
      padding: 8px 12px;
      border-bottom: 1px solid var(--hairline);
      overflow-x: auto;
    }
    .tab {
      flex: 1 1 auto;
      min-height: 44px;
      padding: 0 8px;
      border: 1px solid transparent;
      border-radius: var(--r-md);
      background: transparent;
      color: var(--body);
      font-weight: 500;
      cursor: pointer;
      touch-action: manipulation;
    }
    .tab[aria-current='page'] {
      border-color: var(--control-border);
      background: var(--card);
      color: var(--ink);
    }
    .app {
      grid-template-rows: auto auto minmax(0, 1fr) auto;
    }
    .body {
      grid-template-columns: minmax(0, 1fr);
      padding: 8px;
    }
    .side {
      display: block;
      min-height: 0;
    }
    .side :global(.panel) {
      display: none;
      height: 100%;
    }
    .app[data-view='files'] .side :global([data-panel='files']),
    .app[data-view='branches'] .side :global([data-panel='branches']),
    .app[data-view='commits'] .side :global([data-panel='commits']),
    .app[data-view='stashes'] .side :global([data-panel='stashes']) {
      display: flex;
    }
    .app[data-view='diff'] .side,
    .app:not([data-view='diff']) .main {
      display: none;
    }
    .hints,
    .hide-narrow {
      display: none;
    }
    .repo-name {
      display: none;
    }
    .top {
      gap: 8px;
      padding-left: 12px;
    }
  }
</style>
