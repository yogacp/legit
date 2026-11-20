<script>
  import { onMount, tick, untrack } from 'svelte';
  import BranchSwitcher from './BranchSwitcher.svelte';
  import ConflictBanner from './ConflictBanner.svelte';
  import Dialog from './Dialog.svelte';
  import DiffView from './DiffView.svelte';
  import HistoryView from './HistoryView.svelte';
  import Icon from './Icon.svelte';
  import Panel from './Panel.svelte';
  import SyncBar from './SyncBar.svelte';
  import { errorText, repoApi } from './lib/api.js';

  let { repo, onstatus, onunauthorized, onclose, ondoctor } = $props();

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
  const GLOBAL_HINTS = [['1-4', 'panels'], ['h', 'history'], ['r', 'refresh'], ['?', 'help']];
  const HISTORY_HINTS = [['j / k', 'move'], ['.', 'actions'], ['Enter', 'files'], ['w', 'working copy'], ['r', 'refresh'], ['?', 'help']];
  const ACTIVE_OPERATIONS = ['merge', 'rebase', 'cherry-pick', 'revert'];
  const HUNK_ACTIONS = {
    unstaged: [
      { action: 'stage', label: 'Stage hunk' },
      { action: 'discard', label: 'Discard hunk', danger: true },
    ],
    staged: [{ action: 'unstage', label: 'Unstage hunk' }],
  };

  const api = $derived(repoApi(repo));

  let ready = $state(false);
  let loadError = $state('');
  let status = $state(null);
  let branches = $state([]);
  let commits = $state([]);
  let stashes = $state([]);
  let panel = $state('files');
  let view = $state('files');
  let cursor = $state({ files: 0, branches: 0, commits: 0, stashes: 0 });
  let diff = $state({ title: '', sub: '', text: '', truncated: false, hunks: [], path: null, area: null, loading: false, error: '' });
  let message = $state('');
  let busy = $state(false);
  let notice = $state({ kind: 'ok', text: '' });
  let dialog = $state(null);
  let messageField = $state();
  let mode = $state('working');
  let historyView = $state();
  let switchDialog = $state(null);
  let switchMessageField = $state();
  let switchReturnFocus = null;
  let diffSeq = 0;
  let noticeTimer;

  const operation = $derived((status?.operations ?? []).find((op) => ACTIVE_OPERATIONS.includes(op)) ?? null);
  const conflicts = $derived((status?.files ?? []).filter((f) => f.conflict));
  const switchBlocked = $derived(operation ? `Finish or abort the ${operation} before switching branches` : '');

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
  const hints = $derived(mode === 'history' ? HISTORY_HINTS : [...HINTS[panel], ...GLOBAL_HINTS]);
  const selectedFile = $derived(fileItems[cursor.files]);

  const current = $derived.by(() => {
    if (panel === 'files') {
      const item = fileItems[cursor.files];
      return (
        item && {
          title: item.file.path,
          sub: item.area,
          path: item.file.path,
          area: item.file.conflict ? null : item.area,
          load: () => api.diff(item.file.path, item.area),
        }
      );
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

  async function loadDiff(target) {
    const seq = ++diffSeq;
    if (!target) {
      diff = { title: '', sub: '', text: '', truncated: false, hunks: [], path: null, area: null, loading: false, error: '' };
      return;
    }
    diff.title = target.title;
    diff.sub = target.sub;
    diff.loading = true;
    diff.error = '';
    try {
      const result = await target.load();
      if (seq === diffSeq) diff = { title: target.title, sub: target.sub, hunks: [], path: target.path ?? null, area: target.area ?? null, ...result, loading: false, error: '' };
    } catch (error) {
      if (seq === diffSeq) diff = { ...diff, text: '', loading: false, error: errorText(error) };
    }
  }

  function say(kind, text) {
    clearTimeout(noticeTimer);
    notice = { kind, text };
    if (kind === 'ok') noticeTimer = setTimeout(() => (notice = { kind: 'ok', text: '' }), 4000);
  }

  export async function refresh() {
    try {
      [status, branches, commits, stashes] = await Promise.all([
        api.status(),
        api.branches(),
        api.log(),
        api.stashes(),
      ]);
      loadError = '';
      onstatus?.(status);
      cursor.files = Math.min(cursor.files, Math.max(fileItems.length - 1, 0));
      cursor.branches = Math.min(cursor.branches, Math.max(branches.length - 1, 0));
      cursor.commits = Math.min(cursor.commits, Math.max(commits.length - 1, 0));
      cursor.stashes = Math.min(cursor.stashes, Math.max(stashes.length - 1, 0));
    } catch (error) {
      if (error.status === 401) onunauthorized?.();
      else if (!status) loadError = errorText(error);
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
    switchBranch({ name: item.name, remote: false, local: item.name });
  }

  // The server refuses a dirty tree with code "dirty"; the dialog then asks how to save the changes
  async function switchBranch(target, prepare, message) {
    if (busy) return;
    busy = true;
    try {
      const result = target.remote
        ? await api.checkoutRemote(target.name, prepare, message)
        : await api.checkout(target.name, prepare, message);
      closeSwitchDialog();
      say('ok', result?.note ? `Switched to ${target.local}. ${result.note}.` : `Switched to ${target.local}`);
    } catch (error) {
      if (error.details?.code === 'dirty') {
        switchReturnFocus = document.activeElement;
        switchDialog = { target, step: 'choose', message: '', error: '' };
      }
      else if (switchDialog) switchDialog.error = errorText(error);
      else say('error', errorText(error));
    } finally {
      busy = false;
      refreshAll();
    }
  }

  // The dialog is removed from the DOM rather than closed, so the browser does not restore focus itself.
  // Wait for the removal: while the modal is open, everything behind it is inert and cannot take focus.
  async function closeSwitchDialog() {
    if (!switchDialog) return;
    const back = switchReturnFocus;
    switchDialog = null;
    switchReturnFocus = null;
    await tick();
    if (back instanceof HTMLElement && back.isConnected) back.focus();
  }

  async function commitStep() {
    switchDialog.step = 'commit';
    switchDialog.error = '';
    await tick();
    switchMessageField?.focus();
  }

  function submitSwitchCommit(event) {
    event.preventDefault();
    const text = switchDialog.message.trim();
    if (text !== '') switchBranch(switchDialog.target, 'commit', text);
  }

  function fileLetter(file) {
    if (file.untracked) return '?';
    if (file.conflict) return 'U';
    return file.index !== '.' ? file.index : file.worktree;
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

  export async function focusPanel(id) {
    view = id;
    await tick();
    document.getElementById(`list-${id}`)?.focus();
  }

  function onPanelFocus(id) {
    panel = id;
    view = id;
  }

  function onWindowKey(event) {
    if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
    if (dialog || document.querySelector('dialog[open]')) return;
    const target = event.target;
    if (target instanceof HTMLElement && target.matches('input, textarea, select')) return;
    const index = Number(event.key) - 1;
    if (event.key === 'r') refreshAll();
    else if (event.key === 'h' && mode !== 'history') switchMode('history');
    else if (event.key === 'w' && mode !== 'working') switchMode('working');
    else if (mode !== 'working') return;
    else if (index >= 0 && index < PANELS.length) focusPanel(PANELS[index][0]);
    else if (event.key === 'c') messageField?.focus();
    else return;
    event.preventDefault();
  }

  export function refreshAll() {
    refresh();
    if (mode === 'history') historyView?.refresh();
  }

  async function switchMode(next) {
    mode = next;
    await tick();
    document.getElementById(next === 'history' ? 'list-history' : 'list-files')?.focus();
  }

  function onHunk(action, hunk) {
    const { path, area } = diff;
    if (!path || !area) return;
    const send = () => act(() => api.hunk({ path, area, action, index: hunk.index, id: hunk.id, confirm: action === 'discard' }));
    if (action !== 'discard') return send();
    dialog = {
      type: 'confirm',
      title: 'Discard this hunk?',
      text: `This block of changes in ${path} will be lost. This cannot be undone.`,
      confirmLabel: 'Discard hunk',
      onconfirm: send,
    };
  }

  function onOperation(action) {
    const done = { continue: `Continued ${operation}`, 'amend-continue': 'Amended the commit and continued the rebase', abort: `Aborted ${operation}`, skip: `Skipped a commit in the ${operation}` };
    const run = () => act(() => api.operation(action), done[action]);
    if (action === 'continue' || action === 'amend-continue') return run();
    dialog = {
      type: 'confirm',
      title: action === 'abort' ? `Abort the ${operation}?` : 'Skip this commit?',
      text:
        action === 'abort'
          ? `Your branch goes back to where it was before the ${operation}. Conflict resolutions made so far are lost.`
          : 'The commit that conflicts is left out of the result.',
      confirmLabel: action === 'abort' ? 'Abort' : 'Skip commit',
      onconfirm: run,
    };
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
    await refresh();
    ready = true;
    await tick();
    document.getElementById('list-files')?.focus();
  });
</script>

<svelte:window onkeydown={onWindowKey} onfocus={() => !busy && ready && refresh()} />

{#if loadError}
  <main class="load-error">
    <h1>Could not open {repo}</h1>
    <p role="alert">{loadError}</p>
    <div class="load-actions">
      <button class="btn" type="button" onclick={onclose}><Icon name="caret-left" />Back to repositories</button>
      <button class="btn" type="button" onclick={ondoctor}><Icon name="stethoscope" />Run doctor</button>
    </div>
  </main>
{:else}
  <div class="repo-view" data-view={view} data-mode={mode}>
    <div class="modebar">
      <div class="modebar-start">
        <div class="modes" role="group" aria-label="Repository view">
          <button type="button" class="mode-btn" aria-pressed={mode === 'working'} aria-keyshortcuts="w" onclick={() => switchMode('working')}>Working copy</button>
          <button type="button" class="mode-btn" aria-pressed={mode === 'history'} aria-keyshortcuts="h" onclick={() => switchMode('history')}>History</button>
        </div>
        <BranchSwitcher branch={status?.branch} local={branches} loadRemotes={api.remotes} disabledReason={switchBlocked} onswitch={(target) => switchBranch(target)} />
      </div>
      <SyncBar repoApi={api} {status} onchanged={refreshAll} onnotice={say} {onunauthorized} />
    </div>

    {#if operation}
      <ConflictBanner {operation} {conflicts} {busy} editStop={status?.editStop ?? null} onaction={onOperation} onresolve={(path, side) => act(() => api.resolve(path, side), `Kept ${side === 'ours' ? 'current' : 'incoming'} version of ${path}`)} />
    {/if}

    {#if mode === 'history'}
      <HistoryView bind:this={historyView} repoApi={api} {status} {branches} onchanged={refresh} onnotice={say} onswitch={(target) => switchBranch(target)} {onunauthorized} />
    {:else}
    <nav class="tabs" aria-label="Views">
      {#each [...PANELS, ['diff', 'Diff']] as [id, label]}
        <button type="button" class="tab" aria-current={view === id ? 'page' : undefined} onclick={() => (id === 'diff' ? (view = 'diff') : focusPanel(id))}>
          {label}
        </button>
      {/each}
    </nav>

    <div class="body" id="main">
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
        <DiffView
          title={diff.title}
          sub={diff.sub}
          text={diff.text}
          truncated={diff.truncated}
          loading={diff.loading}
          error={diff.error}
          hunks={diff.hunks ?? []}
          hunkActions={HUNK_ACTIONS[diff.area] ?? []}
          onhunk={onHunk}
          {busy}
        />
        <form class="commit" onsubmit={(e) => (e.preventDefault(), commit())}>
          <label class="field-label" for="commit-message">Commit message</label>
          <textarea
            id="commit-message"
            class="field"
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
    {/if}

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
    {#if dialog.type === 'confirm'}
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
          class="field prompt-field"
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

{#if switchDialog}
  {@const shown = files.slice(0, 8)}
  <Dialog title="Uncommitted changes" onclose={closeSwitchDialog} wide>
    <p class="dialog-text">
      {files.length === 1 ? 'One file has' : `${files.length} files have`} changes that are not committed{#if status?.branch && status.branch !== '(detached)'}{' '}on <code>{status.branch}</code>{/if}. Save them before switching to <code>{switchDialog.target.local}</code>.
    </p>
    <ul class="dirty-files" aria-label="Uncommitted files">
      {#each shown as file (file.path)}
        {@const letter = fileLetter(file)}
        <li>
          <span class="st st-{letter === '?' ? 'untracked' : letter}" aria-hidden="true">{letter}</span>
          <span class="path">{file.path}</span>
          <span class="sr-only">{STATUS_NAMES[letter] ?? letter}</span>
        </li>
      {/each}
    </ul>
    {#if files.length > shown.length}
      <p class="dirty-more">and {files.length - shown.length} more</p>
    {/if}

    {#if switchDialog.step === 'commit'}
      <form class="switch-commit" onsubmit={submitSwitchCommit}>
        <label class="field-label" for="switch-commit-message">Commit message</label>
        <textarea
          id="switch-commit-message"
          class="field"
          rows="3"
          maxlength="20000"
          placeholder="Summarize the change"
          bind:this={switchMessageField}
          bind:value={switchDialog.message}
          aria-describedby="switch-commit-help"
        ></textarea>
        <p class="field-help" id="switch-commit-help">
          Every change above, untracked files included, is committed on <code>{status?.branch ?? 'the current branch'}</code>.
        </p>
        {#if switchDialog.error}<p class="field-error" role="alert">{switchDialog.error}</p>{/if}
        <div class="dialog-actions">
          <button class="btn" type="button" disabled={busy} onclick={() => ((switchDialog.step = 'choose'), (switchDialog.error = ''))}>Back</button>
          <button class="btn primary" type="submit" disabled={busy || switchDialog.message.trim() === ''} aria-busy={busy}>Commit and switch</button>
        </div>
      </form>
    {:else}
      <p class="dialog-text switch-help">
        <strong>Stash</strong> keeps them in the Stash list to apply later. <strong>Commit</strong> records them on the current branch.
      </p>
      {#if switchDialog.error}<p class="field-error switch-error" role="alert">{switchDialog.error}</p>{/if}
      <div class="dialog-actions">
        <button class="btn" type="button" disabled={busy} onclick={closeSwitchDialog}>Cancel</button>
        <button class="btn" type="button" disabled={busy} onclick={commitStep}>Commit…</button>
        <button class="btn primary" type="button" disabled={busy} aria-busy={busy} onclick={() => switchBranch(switchDialog.target, 'stash')}>Stash and switch</button>
      </div>
    {/if}
  </Dialog>
{/if}

<style>
  .repo-view {
    display: flex;
    flex-direction: column;
    min-height: 0;
    min-width: 0;
  }
  .repo-view > :global(.body),
  .repo-view > :global(.history) {
    flex: 1;
  }
  .modebar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 8px 16px;
    padding: 10px 12px 0;
  }
  .modebar-start {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    min-width: 0;
  }
  .modes {
    display: inline-flex;
    padding: 3px;
    border: 1px solid var(--hairline-strong);
    border-radius: var(--r-md);
    background: var(--canvas-soft);
  }
  .mode-btn {
    min-height: 30px;
    padding: 0 14px;
    border: 0;
    border-radius: var(--r-sm);
    background: transparent;
    color: var(--body);
    font: 500 13px var(--sans);
    cursor: pointer;
    transition: background-color var(--ease);
  }
  .mode-btn:hover {
    color: var(--ink);
  }
  .mode-btn[aria-pressed='true'] {
    background: var(--card);
    box-shadow: inset 0 0 0 1px var(--control-border);
    color: var(--ink);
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
  .prompt-field {
    margin: 6px 0 20px;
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

  .dirty-files {
    display: grid;
    gap: 2px;
    max-height: 200px;
    margin: 0 0 8px;
    padding: 8px 12px;
    overflow-y: auto;
    border: 1px solid var(--hairline);
    border-radius: var(--r-md);
    list-style: none;
  }
  .dirty-files li {
    display: flex;
    align-items: baseline;
    gap: 8px;
  }
  .dirty-more {
    margin-bottom: 8px;
    color: var(--muted);
    font-size: 13px;
  }
  .switch-help {
    margin-top: 12px;
    font-size: 13px;
  }
  .switch-help strong {
    color: var(--ink);
    font-weight: 500;
  }
  .switch-error {
    margin-bottom: 16px;
  }
  .switch-commit {
    display: grid;
    gap: 8px;
    margin-top: 12px;
  }
  .switch-commit .dialog-actions {
    margin-top: 12px;
  }

  .load-error {
    max-width: 560px;
    margin: 15vh auto 0;
    padding: 0 24px;
  }
  .load-error h1 {
    margin-bottom: 12px;
    color: var(--ink);
    font-size: 26px;
    font-weight: 400;
    letter-spacing: -0.325px;
    line-height: 1.25;
  }
  .load-error p {
    color: var(--error-text);
  }
  .load-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin-top: 24px;
  }

  @media (max-width: 899px) {
    .modebar {
      padding: 8px 8px 0;
    }
    .mode-btn {
      min-height: 44px;
    }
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
    .repo-view[data-view='files'] .side :global([data-panel='files']),
    .repo-view[data-view='branches'] .side :global([data-panel='branches']),
    .repo-view[data-view='commits'] .side :global([data-panel='commits']),
    .repo-view[data-view='stashes'] .side :global([data-panel='stashes']) {
      display: flex;
    }
    .repo-view[data-view='diff'] .side,
    .repo-view:not([data-view='diff']) .main {
      display: none;
    }
    .hints,
    .hide-narrow {
      display: none;
    }
  }
</style>
