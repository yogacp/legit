<script>
  import { onMount, tick, untrack } from 'svelte';
  import BranchSwitcher from './BranchSwitcher.svelte';
  import ApplyPatchDialog from './ApplyPatchDialog.svelte';
  import BlameDialog from './BlameDialog.svelte';
  import ConflictBanner from './ConflictBanner.svelte';
  import Dialog from './Dialog.svelte';
  import DiffView from './DiffView.svelte';
  import HistoryView from './HistoryView.svelte';
  import Icon from './Icon.svelte';
  import Panel from './Panel.svelte';
  import RepoSettingsDialog from './RepoSettingsDialog.svelte';
  import SyncBar from './SyncBar.svelte';
  import WorktreeDialog from './WorktreeDialog.svelte';
  import WorktreesView from './WorktreesView.svelte';
  import { errorText, repoApi } from './lib/api.js';

  let { repo, initialMode = 'working', initialDraft = '', onstatus, ontabstate, onunauthorized, onclose, ondoctor, onopentab, onopenwindow, onclosetab, onmenustate } = $props();

  const PANELS = [
    ['files', 'Files'],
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
    files: [['space', 'stage / unstage'], ['a', 'stage all'], ['d', 'discard'], ['shift ↑↓', 'select'], ['c', 'commit message']],
    commits: [],
    stashes: [['n', 'stash changes'], ['g', 'pop'], ['d', 'drop']],
  };
  const GLOBAL_HINTS = [['1-3', 'panels'], ['b', 'branches'], ['h', 'history'], ['r', 'refresh'], ['?', 'help']];
  const HISTORY_HINTS = [['j / k', 'move'], ['shift ↑↓', 'select'], ['.', 'actions'], ['Enter', 'files'], ['b', 'branches'], ['w', 'working copy'], ['r', 'refresh'], ['?', 'help']];
  const WORKTREE_HINTS = [['b', 'branches'], ['h', 'history'], ['w', 'working copy'], ['r', 'refresh'], ['?', 'help']];
  const MODE_FOCUS = { working: 'list-files', history: 'list-history', worktrees: 'worktrees-title' };
  const ACTIVE_OPERATIONS = ['merge', 'rebase', 'cherry-pick', 'revert'];
  const HUNK_ACTIONS = {
    unstaged: [
      { action: 'stage', label: 'Stage hunk' },
      { action: 'discard', label: 'Discard hunk', danger: true },
    ],
    staged: [{ action: 'unstage', label: 'Unstage hunk' }],
  };

  // The desktop menu enables its items from this; only the app shell sends it on
  $effect(() => {
    const file = selectedFile?.file;
    const working = mode === 'working';
    const picked = working && pickedKeys.length > 0;
    onmenustate?.({
      working,
      operation: Boolean(operation),
      worktrees: worktrees.length > 1,
      canOpen: Boolean(openInfo?.enabled),
      hasRemote: Boolean(openInfo?.remote),
      commit: commits.length > 0,
      file: working && (picked || Boolean(file)),
      tracked: working && Boolean(file) && !file.untracked && !file.conflict,
      untracked: working && Boolean(file?.untracked),
      conflict: working && Boolean(file?.conflict),
      blame: working ? Boolean(file) && !file.untracked : commits.length > 0,
    });
  });

  const api = $derived(repoApi(repo));
  const FILE_MANAGER = /Mac/i.test(navigator.userAgent) ? 'Finder' : /Win/i.test(navigator.userAgent) ? 'Explorer' : 'the file manager';

  let ready = $state(false);
  let loadError = $state('');
  let status = $state(null);
  let branches = $state([]);
  let commits = $state([]);
  let stashes = $state([]);
  let panel = $state('files');
  let view = $state('files');
  let cursor = $state({ files: 0, commits: 0, stashes: 0 });
  let diff = $state({ title: '', sub: '', text: '', truncated: false, hunks: [], path: null, area: null, loading: false, error: '' });
  // A tab remounts this view; the draft and the view choice come back from the tab
  let message = $state(untrack(() => initialDraft));
  let busy = $state(false);
  let notice = $state({ kind: 'ok', text: '' });
  let dialog = $state(null);
  let messageField = $state();
  let mode = $state(untrack(() => initialMode));
  let historyView = $state();
  let worktreesView = $state();
  let worktrees = $state([]);
  let openInfo = $state(null);
  let repoSettingsOpen = $state(false);
  let repoSettingsTab = $state('template');
  let mergeDialog = $state(null);
  let blameTarget = $state(null);
  let applyPatchOpen = $state(false);
  // The text the commit message box starts with (this repository's template mode decides which one)
  let template = $state('');
  let worktreeDialog = $state(null);
  let branchSwitcher = $state();
  let syncBar = $state();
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
  const commitItems = $derived(commits.map((c) => ({ ...c, key: c.hash })));
  const stashItems = $derived(stashes.map((s) => ({ ...s, key: s.ref })));
  // Keys of the picked Files rows; a file listed as both staged and unstaged counts once, by its path
  let pickedKeys = $state([]);
  const pickedPaths = $derived([...new Set(fileItems.filter((item) => pickedKeys.includes(item.key)).map((item) => item.file.path))]);
  const canCommit = $derived((pickedPaths.length > 0 || staged.length > 0) && message.trim() !== '' && message.trim() !== template.trim() && !busy);
  const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
  const hints = $derived(mode === 'history' ? HISTORY_HINTS : mode === 'worktrees' ? WORKTREE_HINTS : [...HINTS[panel], ...GLOBAL_HINTS]);
  // The view is offered only once there is a second worktree; a tab left on it keeps it
  const showWorktrees = $derived(worktrees.length > 1 || mode === 'worktrees');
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
      loadWorktrees();
      loadOpenInfo();
      cursor.files = Math.min(cursor.files, Math.max(fileItems.length - 1, 0));
      pickedKeys = pickedKeys.filter((key) => fileItems.some((item) => item.key === key));
      cursor.commits = Math.min(cursor.commits, Math.max(commits.length - 1, 0));
      cursor.stashes = Math.min(cursor.stashes, Math.max(stashes.length - 1, 0));
    } catch (error) {
      if (error.status === 401) onunauthorized?.();
      else if (!status) loadError = errorText(error);
      else say('error', errorText(error));
    }
  }

  // Never in the way of the rest of the view: a failed list only hides the Worktrees button
  async function loadWorktrees() {
    try {
      worktrees = (await api.worktrees()).worktrees;
    } catch {
      worktrees = [];
    }
  }

  // The open-in buttons only appear when this server can start programs on the user's computer
  async function loadOpenInfo() {
    try {
      openInfo = await api.openInfo();
    } catch {
      openInfo = null;
    }
  }

  async function loadTemplate() {
    try {
      template = (await api.repoSettings()).commitTemplate.effective;
    } catch {
      template = '';
    }
  }

  // A template fills an empty box, and replaces the previous template if that is all the box holds
  function templateSaved(effective) {
    const previous = template;
    template = effective;
    if (message.trim() === '' || message === previous) message = effective;
  }

  async function openTarget(target, extra) {
    try {
      await api.openTarget(target, extra);
    } catch (error) {
      say('error', errorText(error));
    }
  }

  function openWorktreeDialog(base = null) {
    worktreeDialog = { base };
  }

  function worktreeCreated(name) {
    worktreeDialog = null;
    loadWorktrees();
    onopentab?.(name);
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
    const paths = pickedPaths.length > 0 ? pickedPaths : undefined;
    act(async () => {
      await api.commit(message, paths);
      message = template;
      pickedKeys = [];
    }, paths ? `Committed ${plural(paths.length, 'file')}` : 'Committed');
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
      } else if (error.details?.code === 'worktree' && error.details.worktree) {
        const { worktree } = error.details;
        closeSwitchDialog();
        dialog = {
          type: 'confirm',
          primary: true,
          title: `${target.local} is in another worktree`,
          text: `${error.message} A branch can be checked out in only one worktree at a time. Open that worktree in a new tab?`,
          confirmLabel: 'Open worktree',
          onconfirm: () => onopentab?.(worktree),
        };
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

  // Without a name (empty search in the branch menu) ask for one first
  async function createBranch(name) {
    if (!name) {
      dialog = {
        type: 'prompt',
        title: 'New branch',
        label: 'Branch name',
        placeholder: 'feature/short-name',
        value: '',
        required: true,
        submitLabel: 'Create branch',
        onsubmit: createBranch,
      };
      return;
    }
    await act(() => api.createBranch(name), `Created and switched to ${name}`);
    if (mode === 'history') historyView?.refresh();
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

  function openRepoSettings(tab = 'template') {
    repoSettingsTab = tab;
    repoSettingsOpen = true;
  }

  // Merge… from the menu: pick any other local or remote branch
  async function openMergeDialog() {
    if (operation) return say('error', `Finish or abort the ${operation} first`);
    let remote = [];
    try {
      remote = (await api.remotes()).branches;
    } catch (error) {
      say('error', errorText(error));
    }
    const options = [
      ...branches.filter((b) => !b.current).map((b) => ({ name: b.name, hash: b.hash, label: b.name })),
      ...remote.map((b) => ({ name: b.name, hash: b.hash, label: b.name })),
    ];
    if (options.length === 0) return say('error', 'There is no other branch to merge');
    mergeDialog = { options, value: options[0].name };
  }

  function submitMerge(event) {
    event.preventDefault();
    const { options, value } = mergeDialog;
    const target = options.find((o) => o.name === value);
    mergeDialog = null;
    if (target) act(() => api.commitAction('merge', { hash: target.hash, ref: target.name }), `Merged ${target.name}`);
  }

  function tagHead() {
    if (!status?.oid || status.oid === '(initial)') return say('error', 'There is no commit to tag yet');
    dialog = {
      type: 'prompt',
      title: 'Tag the current commit',
      label: 'Tag name',
      placeholder: 'v1.0.0',
      value: '',
      required: true,
      submitLabel: 'Create tag',
      onsubmit: (name) => act(() => api.commitAction('tag', { hash: status.oid, name }), `Tagged ${name}`),
    };
  }

  async function archiveHead() {
    if (!status?.oid || status.oid === '(initial)') return say('error', 'There is no commit to archive yet');
    try {
      await api.downloadArchive(status.oid);
    } catch (error) {
      say('error', errorText(error));
    }
  }

  // Files for the Actions menu: the picked ones, else the selected one; only in the Working copy view
  function chosenFiles(options = {}) {
    if (mode !== 'working') return say('error', 'Open Working copy and select a file first');
    const items = pickedKeys.length > 0 ? fileItems.filter((item) => pickedKeys.includes(item.key)) : selectedFile ? [selectedFile] : [];
    const files = [...new Map(items.map((item) => [item.file.path, item.file])).values()].filter((file) => (options.tracked ? !file.untracked : options.untracked ? file.untracked : true));
    if (files.length === 0) return say('error', options.tracked ? 'Select a tracked file first' : options.untracked ? 'Select an untracked file first (a tracked one: stop tracking it first)' : 'Select a file first');
    return files;
  }

  function stopTracking() {
    const files = chosenFiles({ tracked: true });
    if (!files) return;
    const paths = files.map((f) => f.path);
    dialog = {
      type: 'confirm',
      title: 'Stop tracking?',
      text: `${paths.length === 1 ? paths[0] : `${paths.length} files`} stays on disk, but git stops following ${paths.length === 1 ? 'it' : 'them'}: the removal is staged, and the file shows as untracked after you commit it.`,
      confirmLabel: 'Stop tracking',
      onconfirm: () => act(() => api.untrack(paths), `Stopped tracking ${plural(paths.length, 'file')}`),
    };
  }

  function ignoreFiles() {
    const files = chosenFiles({ untracked: true });
    if (!files) return;
    const paths = files.map((f) => f.path);
    dialog = {
      type: 'confirm',
      title: 'Add to .gitignore?',
      text: `${paths.length === 1 ? paths[0] : `${paths.length} files`} will be listed in .gitignore, so git stops showing ${paths.length === 1 ? 'it' : 'them'}.`,
      confirmLabel: 'Ignore',
      primary: true,
      onconfirm: () =>
        act(async () => {
          for (const path of paths) await api.ignore(path);
        }, `Ignored ${plural(paths.length, 'file')}`),
    };
  }

  function resolveSelected(side) {
    const file = selectedFile?.file;
    if (mode !== 'working' || !file?.conflict) return say('error', 'Select a file with a conflict first');
    act(() => api.resolve(file.path, side), `Kept the ${side === 'ours' ? 'current' : 'incoming'} version of ${file.path}`);
  }

  function blameFromMenu() {
    if (mode === 'history') {
      const target = historyView?.selectedFilePath();
      return target ? (blameTarget = target) : say('error', 'Select a file in Changed files first');
    }
    const files = chosenFiles({ tracked: true });
    if (files) blameTarget = { path: files[0].path, hash: '' };
  }

  async function openBlamedCommit(hash) {
    blameTarget = null;
    await switchMode('history');
    historyView?.jumpTo(hash);
  }

  async function createPatchFromMenu() {
    if (mode === 'history') return historyView?.createPatch() || say('error', 'Select a commit first');
    const commit = commits[cursor.commits];
    if (!commit) return say('error', 'There is no commit yet');
    try {
      say('ok', `Downloaded ${await api.downloadPatch(commit.hash)}`);
    } catch (error) {
      say('error', errorText(error));
    }
  }

  async function resetFromMenu() {
    await switchMode('history');
    if (!historyView?.openReset()) say('error', 'Select a commit in History first');
  }

  // What the desktop menu asks of the repository in this tab
  export function menuAction(action) {
    const sync = (body) => syncBar?.startSync(body);
    const actions = {
      'view-working': () => switchMode('working'),
      'view-history': () => switchMode('history'),
      'view-worktrees': () => showWorktrees && switchMode('worktrees'),
      'repo-settings': () => openRepoSettings(),
      'add-remote': () => openRepoSettings('remotes'),
      'add-submodule': () => openRepoSettings('submodules'),
      'add-subtree': () => openRepoSettings('subtrees'),
      'git-lfs': () => openRepoSettings('lfs'),
      'git-flow': () => openRepoSettings('gitflow'),
      refresh: () => refreshAll(),
      commit: async () => {
        if (mode !== 'working') await switchMode('working');
        messageField?.focus();
      },
      stash: () => stashPush(),
      push: () => sync({ action: 'push' }),
      pull: () => sync({ action: 'pull' }),
      fetch: () => sync({ action: 'fetch' }),
      checkout: () => !switchBlocked && branchSwitcher?.openMenu(),
      branch: () => createBranch(''),
      merge: () => openMergeDialog(),
      tag: () => tagHead(),
      archive: () => archiveHead(),
      rebase: async () => {
        await switchMode('history');
        say('ok', 'Choose a commit, then “Rebase children … interactively…” in its menu');
      },
      'view-remote': () => openTarget('remote'),
      'pull-request': () => openTarget('pull-request'),
      'show-folder': () => openTarget('folder'),
      'open-terminal': () => openTarget('terminal'),
      'create-patch': () => createPatchFromMenu(),
      blame: () => blameFromMenu(),
      'apply-patch': () => (applyPatchOpen = true),
      stage: () => {
        const files = chosenFiles();
        if (files) act(() => api.stage(files.map((f) => f.path)));
      },
      unstage: () => {
        const files = chosenFiles();
        if (files) act(() => api.unstage(files.map((f) => f.path)));
      },
      untrack: () => stopTracking(),
      ignore: () => ignoreFiles(),
      reset: () => resetFromMenu(),
      continue: () => (operation ? onOperation('continue') : say('error', 'No merge, rebase, cherry-pick or revert is in progress')),
      abort: () => (operation ? onOperation('abort') : say('error', 'No merge, rebase, cherry-pick or revert is in progress')),
      'resolve-ours': () => resolveSelected('ours'),
      'resolve-theirs': () => resolveSelected('theirs'),
    };
    actions[action]?.();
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
    else if (event.key === 'b' && !switchBlocked) branchSwitcher?.openMenu();
    else if (mode !== 'working') return;
    else if (index >= 0 && index < PANELS.length) focusPanel(PANELS[index][0]);
    else if (event.key === 'c') messageField?.focus();
    else return;
    event.preventDefault();
  }

  export function refreshAll() {
    refresh();
    if (mode === 'history') historyView?.refresh();
    if (mode === 'worktrees') worktreesView?.refresh();
  }

  async function switchMode(next) {
    mode = next;
    await tick();
    document.getElementById(MODE_FOCUS[next])?.focus();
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

  // Report under the repository this view was created for: during a tab switch the prop may already name the next one
  const ownRepo = untrack(() => repo);
  $effect(() => {
    const state = { mode, draft: message };
    untrack(() => ontabstate?.(ownRepo, state));
  });

  onMount(async () => {
    await refresh();
    await loadTemplate();
    if (message.trim() === '') message = template;
    ready = true;
    await tick();
    // Someone working the tab bar with the keyboard keeps their place there
    if (document.activeElement?.closest('[role="tablist"]')) return;
    document.getElementById(MODE_FOCUS[mode] ?? 'list-files')?.focus();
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
          {#if showWorktrees}
            <button type="button" class="mode-btn" aria-pressed={mode === 'worktrees'} onclick={() => switchMode('worktrees')}>
              Worktrees <span class="mode-count">{worktrees.length}</span>
            </button>
          {/if}
        </div>
        <BranchSwitcher
          bind:this={branchSwitcher}
          branch={status?.branch}
          local={branches}
          loadRemotes={api.remotes}
          disabledReason={switchBlocked}
          onswitch={(target) => switchBranch(target)}
          oncreate={createBranch}
          onworktree={() => openWorktreeDialog()}
        />
        <button class="icon-btn" type="button" onclick={() => openRepoSettings()} aria-label="Repository settings" title="Repository settings">
          <Icon name="gear" />
        </button>
        <button class="icon-btn" type="button" onclick={() => (applyPatchOpen = true)} aria-label="Apply a patch" title="Apply a patch">
          <Icon name="file-arrow-down" />
        </button>
        {#if openInfo?.enabled}
          <div class="open-tools" role="group" aria-label="Open this repository">
            <button
              class="icon-btn"
              type="button"
              disabled={!openInfo.remote}
              onclick={() => openTarget('remote')}
              aria-label="View remote in the browser"
              title={openInfo.remote ? `View remote: ${openInfo.remote.url}` : 'This repository has no remote with a web page'}
            >
              <Icon name="globe-simple" />
            </button>
            <button class="icon-btn" type="button" onclick={() => openTarget('folder')} aria-label="Show in {FILE_MANAGER}" title="Show in {FILE_MANAGER}">
              <Icon name="folder-open" />
            </button>
            <button class="icon-btn" type="button" onclick={() => openTarget('terminal')} aria-label="Open in Terminal" title="Open in Terminal">
              <Icon name="terminal-window" />
            </button>
          </div>
        {/if}
      </div>
      <SyncBar bind:this={syncBar} repoApi={api} {status} onchanged={refreshAll} onnotice={say} {onunauthorized} />
    </div>

    {#if operation}
      <ConflictBanner {operation} {conflicts} {busy} editStop={status?.editStop ?? null} onaction={onOperation} onresolve={(path, side) => act(() => api.resolve(path, side), `Kept ${side === 'ours' ? 'current' : 'incoming'} version of ${path}`)} />
    {/if}

    {#if mode === 'history'}
      <HistoryView
        bind:this={historyView}
        repoApi={api}
        {status}
        {branches}
        onchanged={refresh}
        onnotice={say}
        onswitch={(target) => switchBranch(target)}
        onworktree={(commit) => openWorktreeDialog({ hash: commit.hash, label: commit.hash.slice(0, 7) })}
        onpush={(body) => syncBar?.startSync(body)}
        onblame={(target) => (blameTarget = target)}
        {openInfo}
        onopen={openTarget}
        {onunauthorized}
      />
    {:else if mode === 'worktrees'}
      <WorktreesView
        bind:this={worktreesView}
        repoApi={api}
        {onopentab}
        {onopenwindow}
        {onclosetab}
        onadd={() => openWorktreeDialog()}
        onnotice={say}
        onchanged={loadWorktrees}
        {onunauthorized}
      />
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
          note={pickedPaths.length > 0 ? `${pickedPaths.length} selected` : ''}
          multiselect
          picked={pickedKeys}
          onpick={(keys) => (pickedKeys = keys)}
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
        >
          {#snippet actions()}
            <button class="btn small" type="button" disabled={!diff.path || diff.area === 'untracked' || selectedFile?.file.untracked} onclick={() => (blameTarget = { path: diff.path, hash: '' })}>Blame</button>
          {/snippet}
        </DiffView>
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
            <p class="commit-hint" id="commit-hint">
              {#if pickedPaths.length > 0}
                Only the {plural(pickedPaths.length, 'selected file')}, with all their changes{#if status?.branch}{' '}on <code>{status.branch}</code>{/if}; other staged changes stay staged.
              {:else}
                {staged.length} staged{#if status?.branch}{' '}on <code>{status.branch}</code>{/if}
                <span class="hide-narrow"> · <kbd>Ctrl / ⌘ Enter</kbd> to commit</span>
              {/if}
            </p>
            <button class="btn primary" type="submit" disabled={!canCommit} aria-busy={busy} aria-describedby="commit-hint">
              {pickedPaths.length > 0 ? `Commit ${plural(pickedPaths.length, 'selected file')}` : 'Commit'}
            </button>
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
        <button class="btn" class:danger={!dialog.primary} class:primary={dialog.primary} type="button" onclick={confirmDialog}>{dialog.confirmLabel}</button>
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

{#if repoSettingsOpen}
  <RepoSettingsDialog
    {repo}
    repoApi={api}
    {openInfo}
    initialTab={repoSettingsTab}
    onclose={() => (repoSettingsOpen = false)}
    ontemplate={templateSaved}
    onremotes={refreshAll}
    {onunauthorized}
  />
{/if}

{#if applyPatchOpen}
  <ApplyPatchDialog
    repoApi={api}
    onclose={() => (applyPatchOpen = false)}
    onapplied={(message) => {
      applyPatchOpen = false;
      say('ok', message);
      refreshAll();
    }}
  />
{/if}

{#if blameTarget}
  <BlameDialog repoApi={api} target={blameTarget} onclose={() => (blameTarget = null)} onopen={openBlamedCommit} />
{/if}

{#if mergeDialog}
  <Dialog title="Merge into {status?.branch ?? 'the current branch'}" onclose={() => (mergeDialog = null)}>
    <form onsubmit={submitMerge}>
      <label class="field-label" for="merge-branch">Branch to merge</label>
      <select id="merge-branch" class="field merge-select" bind:value={mergeDialog.value}>
        {#each mergeDialog.options as option (option.name)}<option value={option.name}>{option.label}</option>{/each}
      </select>
      <p class="dialog-text merge-help">Git creates a merge commit, or fast-forwards when possible. Conflicts stop the merge so you can resolve them.</p>
      <div class="dialog-actions">
        <button class="btn" type="button" onclick={() => (mergeDialog = null)}>Cancel</button>
        <button class="btn primary" type="submit">Merge</button>
      </div>
    </form>
  </Dialog>
{/if}

{#if worktreeDialog}
  <WorktreeDialog
    repoApi={api}
    branches={branches}
    {worktrees}
    base={worktreeDialog.base}
    startLabel={status?.branch && status.branch !== '(detached)' ? status.branch : 'HEAD'}
    onclose={() => (worktreeDialog = null)}
    oncreated={worktreeCreated}
  />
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
  .repo-view > :global(.history),
  .repo-view > :global(.worktrees) {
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
  .open-tools {
    display: inline-flex;
    gap: 2px;
  }
  .mode-count {
    margin-left: 2px;
    color: var(--muted);
    font: 400 12px var(--mono);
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
    grid-template-rows: minmax(0, 5fr) minmax(0, 4fr) minmax(0, 2fr);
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
  .merge-select {
    margin: 6px 0 12px;
  }
  .merge-help {
    margin-bottom: 16px;
    color: var(--muted);
    font-size: 13px;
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
  .meta {
    color: var(--muted);
    font-size: 12px;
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
