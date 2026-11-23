<script>
  import { onMount, tick, untrack } from 'svelte';
  import CommitGraph from './CommitGraph.svelte';
  import BranchDialogs from './BranchDialogs.svelte';
  import ContextMenu from './ContextMenu.svelte';
  import Dialog from './Dialog.svelte';
  import DiffView from './DiffView.svelte';
  import Icon from './Icon.svelte';
  import Panel from './Panel.svelte';
  import RebaseEditor from './RebaseEditor.svelte';
  import { errorText } from './lib/api.js';
  import { localNameOf } from './lib/branch-filter.js';
  import { layoutGraph } from './lib/graph.js';
  import { viewPrefs } from './lib/view-prefs.svelte.js';
  import { parseTrack, trackText } from './lib/track.js';

  let { repoApi, status, branches, onchanged, onnotice, onswitch, onworktree, onpush, openInfo = null, onopen, onblame, onunauthorized } = $props();

  const PAGE = 300;
  const AI_CHUNK = 500;
  const AI_SOURCES = { notes: 'recorded in git notes', trailer: 'named in the commit message', author: 'the commit author', log: 'matched in the Claude Code logs' };
  const STATUS_NAMES = { A: 'added', M: 'modified', D: 'deleted', R: 'renamed', C: 'copied', T: 'type changed' };
  const RESET_MODES = [
    ['soft', 'Soft', 'Keep all changes staged. Only the branch moves.'],
    ['mixed', 'Mixed', 'Keep all changes in your files, unstaged.'],
    ['hard', 'Hard', 'Discard every change after this commit, including uncommitted work.'],
  ];

  let scope = $state('all');
  let showRemotes = $state(true);
  let commits = $state([]);
  let hasMore = $state(false);
  let loading = $state(false);
  let loadError = $state('');
  let cursor = $state(0);
  let tags = $state([]);
  // hash → { agent, model, source, confidence } or null, filled after each page of history
  let ai = $state({});
  let remoteBranches = $state([]);
  let remoteNames = $state([]);
  let branchDialog = $state(null);

  let details = $state(null);
  let detailsError = $state('');
  let fileCursor = $state(0);
  let fileDiff = $state({ title: '', sub: '', text: '', truncated: false, hunks: [], loading: false, error: '' });

  let menu = $state(null);
  let dialog = $state(null);
  let rebaseBase = $state(null);
  let rebaseMarked = $state([]);
  // Commits picked with Cmd/Ctrl or Shift; the actions menu then works on all of them
  let picked = $state([]);
  let anchor = null;
  let busy = $state(false);
  let list = $state();
  let detailsSeq = 0;
  let diffSeq = 0;

  const layout = $derived(layoutGraph(commits));
  // Commits reachable from HEAD within the loaded history; others cannot be the base of an interactive rebase
  const headAncestors = $derived.by(() => {
    const parents = new Map(commits.map((c) => [c.hash, c.parents]));
    const seen = new Set();
    const stack = headHash ? [headHash] : [];
    while (stack.length > 0) {
      const hash = stack.pop();
      if (seen.has(hash) || !parents.has(hash)) continue;
      seen.add(hash);
      stack.push(...parents.get(hash));
    }
    return seen;
  });
  // Local branch name -> how far it is ahead of or behind its upstream
  const trackOf = $derived(new Map((branches ?? []).map((b) => [b.name, { ...parseTrack(b.track), upstream: b.upstream }])));
  const selected = $derived(commits[cursor]);
  const indexOf = $derived(new Map(commits.map((c, i) => [c.hash, i])));
  // The list is newest first; actions and copies use oldest first
  const pickedOldestFirst = $derived([...picked].filter((h) => indexOf.has(h)).sort((a, b) => indexOf.get(b) - indexOf.get(a)));
  const headHash = $derived(status?.oid ?? null);
  const branch = $derived(status?.branch && status.branch !== '(detached)' ? status.branch : null);
  const files = $derived((details?.files ?? []).map((f) => ({ ...f, key: `${f.orig ?? ''}>${f.path}` })));
  const selectedFile = $derived(files[fileCursor]);
  const jumpTargets = $derived([
    ['Branches', (branches ?? []).map((b) => [b.name, b.hash])],
    ['Remote branches', remoteBranches.map((b) => [b.name, b.hash])],
    ['Tags', tags.map((t) => [t.name, t.hash])],
  ]);

  function fail(error) {
    if (error?.status === 401) onunauthorized?.();
    else onnotice?.('error', errorText(error));
  }

  async function loadRefs() {
    try {
      const [t, r] = await Promise.all([repoApi.tags(), repoApi.remotes()]);
      tags = t;
      remoteBranches = r.branches;
      remoteNames = r.remotes;
    } catch (error) {
      fail(error);
    }
  }

  async function load({ append = false } = {}) {
    loading = true;
    const keep = selected?.hash;
    try {
      const page = await repoApi.history({ scope, remotes: showRemotes, skip: append ? commits.length : 0, limit: PAGE });
      commits = append ? [...commits, ...page.commits] : page.commits;
      hasMore = page.hasMore;
      if (!append) ai = {};
      loadAi(page.commits);
      loadError = '';
      if (!append) {
        const index = keep ? commits.findIndex((c) => c.hash === keep) : -1;
        cursor = index >= 0 ? index : 0;
      }
    } catch (error) {
      if (error.status === 401) onunauthorized?.();
      else loadError = errorText(error);
    } finally {
      loading = false;
    }
  }

  // The AI labels are extra: the history shows without them while they load
  async function loadAi(list) {
    const missing = list.map((c) => c.hash).filter((hash) => !Object.hasOwn(ai, hash));
    for (let i = 0; i < missing.length; i += AI_CHUNK) {
      try {
        const { commits: found } = await repoApi.ai(missing.slice(i, i + AI_CHUNK));
        ai = { ...ai, ...found };
      } catch (error) {
        fail(error);
        return;
      }
    }
  }

  const aiName = (info) => `${info.model ?? info.agent}${info.confidence === 'estimated' ? ' (estimated)' : ''}`;
  function aiSource(info) {
    if (info.confidence === 'estimated') return `estimated: ${info.edited} of ${info.files} changed ${info.files === 1 ? 'file was' : 'files were'} edited in Claude Code before this commit`;
    return AI_SOURCES[info.source] ?? info.source;
  }

  export async function refresh() {
    await Promise.all([load(), loadRefs()]);
  }

  export function jumpTo(hash) {
    return jump(hash);
  }

  // The file selected in Changed files, for blame from the desktop menu
  export function selectedFilePath() {
    return selectedFile && details ? { path: selectedFile.path, hash: details.hash } : null;
  }

  async function jump(hash) {
    if (!hash) return;
    let index = commits.findIndex((c) => c.hash === hash);
    for (let page = 0; index < 0 && hasMore && page < 5; page += 1) {
      await load({ append: true });
      index = commits.findIndex((c) => c.hash === hash);
    }
    if (index < 0) {
      onnotice?.('error', scope === 'current' ? 'That commit is not on the current branch. Switch the filter to All branches.' : 'That commit is not in the loaded history.');
      return;
    }
    cursor = index;
    await tick();
    list?.focus();
  }

  $effect(() => {
    const hash = selected?.hash;
    untrack(() => loadDetails(hash));
  });

  $effect(() => {
    const file = selectedFile;
    const hash = details?.hash;
    untrack(() => loadFileDiff(hash, file));
  });

  $effect(() => {
    if (commits.length === 0) return;
    document.getElementById(`commit-${cursor}`)?.scrollIntoView({ block: 'nearest' });
  });

  async function loadDetails(hash) {
    const seq = ++detailsSeq;
    detailsError = '';
    if (!hash) {
      details = null;
      return;
    }
    try {
      const result = await repoApi.commitDetails(hash);
      if (seq !== detailsSeq) return;
      details = result;
      fileCursor = 0;
    } catch (error) {
      if (seq !== detailsSeq) return;
      details = null;
      if (error.status === 401) onunauthorized?.();
      else detailsError = errorText(error);
    }
  }

  async function loadFileDiff(hash, file) {
    const seq = ++diffSeq;
    if (!hash || !file) {
      fileDiff = { title: '', sub: '', text: '', truncated: false, hunks: [], loading: false, error: '' };
      return;
    }
    fileDiff = { ...fileDiff, title: file.path, sub: STATUS_NAMES[file.status] ?? file.status, loading: true, error: '' };
    try {
      const result = await repoApi.commitFile(hash, file.path, file.orig);
      if (seq === diffSeq) fileDiff = { title: file.path, sub: STATUS_NAMES[file.status] ?? file.status, ...result, loading: false, error: '' };
    } catch (error) {
      if (seq === diffSeq) fileDiff = { ...fileDiff, text: '', hunks: [], loading: false, error: errorText(error) };
    }
  }

  async function run(work, success) {
    if (busy) return;
    busy = true;
    try {
      await work();
      if (success) onnotice?.('ok', success);
    } catch (error) {
      fail(error);
    } finally {
      busy = false;
      onchanged?.();
      await refresh();
    }
  }

  const short = (hash) => hash.slice(0, 7);

  function confirmAction({ title, text, label, danger = false, action, body = {}, success }) {
    dialog = {
      kind: 'confirm',
      title,
      text,
      label,
      danger,
      onconfirm: () => run(() => repoApi.commitAction(action, { hash: selected.hash, ...body }), success),
    };
  }

  function confirmRef({ title, text, label, action, hash, body = {}, success }) {
    dialog = { kind: 'confirm', title, text, label, danger: false, onconfirm: () => run(() => repoApi.commitAction(action, { hash, ...body }), success) };
  }

  async function copyText(text, what) {
    try {
      await navigator.clipboard.writeText(text);
      onnotice?.('ok', `Copied ${what}`);
    } catch {
      dialog = { kind: 'copy', title: `Copy ${what}`, value: text };
    }
  }

  function branchMenuItems(b) {
    const target = branch ?? 'HEAD';
    const here = Boolean(b.current);
    const merges = `Merge ${b.name} into ${target}…`;
    return [
      { label: `Checkout ${b.name}`, disabled: here, reason: 'Already checked out', onselect: () => onswitch({ name: b.name, remote: false, local: b.name }) },
      {
        label: merges,
        disabled: here,
        reason: 'This is the current branch',
        onselect: () =>
          confirmRef({
            title: `Merge ${b.name} into ${target}?`,
            text: 'Git creates a merge commit, or fast-forwards when possible. Conflicts stop the merge so you can resolve them.',
            label: 'Merge',
            action: 'merge',
            hash: b.hash,
            body: { ref: b.name },
            success: `Merged ${b.name}`,
          }),
      },
      {
        label: `Rebase ${target} onto ${b.name}…`,
        disabled: here || !branch,
        reason: branch ? 'This is the current branch' : 'Check out a branch first',
        onselect: () =>
          confirmRef({
            title: `Rebase ${target} onto ${b.name}?`,
            text: `The commits on ${target} are rewritten on top of ${b.name}. Do not rebase commits other people already pulled.`,
            label: 'Rebase',
            action: 'rebase',
            hash: b.hash,
            success: `Rebased ${target}`,
          }),
      },
      { separator: true },
      { label: b.upstream ? `Push to ${b.upstream} (tracked)` : 'Push…', onselect: () => onpush?.({ action: 'push', branch: b.name }) },
      ...(remoteNames.length > 1 ? remoteNames.map((name) => ({ label: `Push to ${name}`, onselect: () => onpush?.({ action: 'push', branch: b.name, remote: name }) })) : []),
      { label: 'Track remote branch…', onselect: () => (branchDialog = { kind: 'upstream', branch: b }) },
      { separator: true },
      { label: 'Diff against current…', disabled: here, reason: 'This is the current branch', onselect: () => (branchDialog = { kind: 'diff', branch: b }) },
      { separator: true },
      { label: 'Rename…', onselect: () => (branchDialog = { kind: 'rename', branch: b }) },
      { label: `Delete ${b.name}…`, danger: true, disabled: here, reason: 'Switch to another branch first', onselect: () => (branchDialog = { kind: 'delete', branch: b }) },
      { separator: true },
      { label: 'Copy branch name', onselect: () => copyText(b.name, 'branch name') },
      ...(openInfo?.enabled
        ? [
            {
              label: 'Create Pull Request…',
              disabled: !openInfo.remote,
              reason: 'This repository has no remote with a web page',
              onselect: () => onopen?.('pull-request', { branch: b.name }),
            },
          ]
        : []),
    ];
  }

  function remoteMenuItems(b) {
    const target = branch ?? 'HEAD';
    return [
      { label: `Checkout ${b.name}…`, onselect: () => onswitch({ name: b.name, remote: true, local: localNameOf(b) }) },
      {
        label: `Merge ${b.name} into ${target}…`,
        onselect: () =>
          confirmRef({
            title: `Merge ${b.name} into ${target}?`,
            text: 'Git creates a merge commit, or fast-forwards when possible. Conflicts stop the merge so you can resolve them.',
            label: 'Merge',
            action: 'merge',
            hash: b.hash,
            body: { ref: b.name },
            success: `Merged ${b.name}`,
          }),
      },
      { separator: true },
      { label: 'Diff against current…', onselect: () => (branchDialog = { kind: 'diff', branch: { name: b.name } }) },
      { separator: true },
      { label: 'Copy branch name', onselect: () => copyText(b.name, 'branch name') },
    ];
  }

  function openRefMenu(x, y, items, name) {
    menu = { x, y, items, label: `Actions for ${name}` };
  }

  function onRefContext(event, items, name) {
    event.preventDefault();
    openRefMenu(event.clientX, event.clientY, items, name);
  }

  function onRefKey(event, items, name) {
    if (event.key !== 'ContextMenu' && !(event.key === 'F10' && event.shiftKey)) return;
    event.preventDefault();
    const rect = event.currentTarget.getBoundingClientRect();
    openRefMenu(rect.left + 24, rect.bottom, items, name);
  }

  async function copySha(hash) {
    try {
      await navigator.clipboard.writeText(hash);
      onnotice?.('ok', `Copied ${short(hash)}`);
    } catch {
      dialog = { kind: 'copy', title: 'Copy SHA-1', value: hash };
    }
  }

  async function copyShas(hashes) {
    const text = hashes.join('\n');
    try {
      await navigator.clipboard.writeText(text);
      onnotice?.('ok', `Copied ${hashes.length} SHA-1s`);
    } catch {
      dialog = { kind: 'copy', title: 'Copy SHA-1s', value: text };
    }
  }

  function confirmMany({ title, text, label, action, hashes, success }) {
    dialog = {
      kind: 'confirm',
      title,
      text,
      label,
      onconfirm: () =>
        run(async () => {
          await repoApi.commitAction(action, { hashes });
          picked = [];
        }, success),
    };
  }

  function multiMenuItems(hashes) {
    const count = hashes.length;
    const commitsPicked = hashes.map((h) => commits[indexOf.get(h)]);
    const hasMerge = commitsPicked.some((c) => c.parents.length > 1);
    const onCurrent = commitsPicked.filter((c) => headAncestors.has(c.hash)).length;
    const oldest = commitsPicked[0];
    const target = branch ?? 'HEAD';
    return [
      {
        label: `Cherry pick ${count} commits…`,
        disabled: hasMerge || onCurrent > 0,
        reason: hasMerge ? 'Contains a merge commit; cherry-pick merges one at a time' : `${onCurrent} of them are already on ${target}`,
        onselect: () =>
          confirmMany({
            title: `Cherry-pick ${count} commits onto ${target}?`,
            text: 'Git applies them oldest first as new commits on the current branch. A conflict stops the series so you can resolve it, skip that commit or abort.',
            label: `Cherry pick ${count} commits`,
            action: 'cherry-pick',
            hashes,
            success: `Cherry-picked ${count} commits`,
          }),
      },
      {
        label: `Reverse ${count} commits…`,
        disabled: hasMerge,
        reason: 'Contains a merge commit; reverse merges one at a time',
        onselect: () =>
          confirmMany({
            title: `Reverse ${count} commits?`,
            text: 'Git adds a new commit undoing each of them, newest first (git revert). History is not rewritten.',
            label: `Reverse ${count} commits`,
            action: 'revert',
            hashes,
            success: `Reversed ${count} commits`,
          }),
      },
      {
        label: `Rebase interactively with these ${count} commits…`,
        disabled: !branch || onCurrent < count || oldest.parents.length === 0,
        reason: !branch ? 'Check out a branch first' : onCurrent < count ? `Only commits on ${target} can be rebased here` : 'The selection includes the first commit',
        onselect: () => {
          rebaseMarked = hashes;
          rebaseBase = oldest.parents[0];
        },
      },
      { separator: true },
      { label: `Create patch (${count} commits)`, onselect: () => downloadWith(() => repoApi.downloadPatchSeries(hashes)) },
      { label: `Copy ${count} SHA-1s`, onselect: () => copyShas(hashes) },
    ];
  }

  // Called by the desktop menu on the commit selected here
  export function createPatch() {
    if (!selected) return false;
    downloadWith(() => repoApi.downloadPatch(selected.hash));
    return true;
  }

  export function openReset() {
    if (!selected) return false;
    dialog = { kind: 'reset', title: `Reset ${branch ?? 'HEAD'} to ${short(selected.hash)}`, mode: 'mixed', confirmName: '', error: '' };
    return true;
  }

  async function downloadWith(work) {
    try {
      const name = await work();
      onnotice?.('ok', `Downloaded ${name}`);
    } catch (error) {
      fail(error);
    }
  }

  function menuItems(commit) {
    const isHead = commit.hash === headHash;
    const onBranch = Boolean(branch);
    const target = branch ?? 'HEAD';
    const tipRef =
      commit.refs.find((r) => r.type === 'branch' && r.name !== branch) ?? commit.refs.find((r) => r.type === 'remote');
    const mergeName = tipRef?.name ?? short(commit.hash);
    return [
      {
        label: 'Checkout…',
        disabled: isHead,
        reason: 'Already checked out',
        onselect: () =>
          confirmAction({
            title: `Check out ${short(commit.hash)}?`,
            text: 'You will be on a detached HEAD, not on a branch. Create a branch first if you plan to commit there.',
            label: 'Check out',
            action: 'checkout',
            success: `Checked out ${short(commit.hash)}`,
          }),
      },
      {
        label: `Merge into ${target}…`,
        disabled: isHead,
        reason: 'This is the current commit',
        onselect: () =>
          confirmAction({
            title: `Merge ${mergeName} into ${target}?`,
            text: 'Git creates a merge commit, or fast-forwards when possible. Conflicts stop the merge so you can resolve them.',
            label: 'Merge',
            action: 'merge',
            body: tipRef ? { ref: tipRef.name } : {},
            success: `Merged ${mergeName}`,
          }),
      },
      {
        label: `Rebase ${target} onto this…`,
        disabled: isHead || !onBranch,
        reason: onBranch ? 'This is the current commit' : 'Check out a branch first',
        onselect: () =>
          confirmAction({
            title: `Rebase ${target} onto ${short(commit.hash)}?`,
            text: `The commits on ${target} are rewritten on top of this commit. Do not rebase commits other people already pulled.`,
            label: 'Rebase',
            action: 'rebase',
            success: `Rebased ${target}`,
          }),
      },
      {
        label: `Rebase children of ${short(commit.hash)} interactively…`,
        disabled: isHead || !onBranch || !headAncestors.has(commit.hash),
        reason: !onBranch ? 'Check out a branch first' : isHead ? 'There are no commits after this one' : `Not part of ${target}`,
        onselect: () => (rebaseBase = commit.hash),
      },
      { separator: true },
      { label: 'Tag…', onselect: () => (dialog = { kind: 'tag', title: `Tag ${short(commit.hash)}`, name: '', message: '' }) },
      { label: 'Branch…', onselect: () => (dialog = { kind: 'branch', title: `New branch at ${short(commit.hash)}`, name: '', checkout: true }) },
      { label: 'Worktree…', onselect: () => onworktree?.(commit) },
      { label: 'Archive (zip)', onselect: () => downloadWith(() => repoApi.downloadArchive(commit.hash)) },
      { separator: true },
      {
        label: `Reset ${target} to this commit…`,
        danger: true,
        onselect: () => (dialog = { kind: 'reset', title: `Reset ${target} to ${short(commit.hash)}`, mode: 'mixed', confirmName: '', error: '' }),
      },
      {
        label: 'Reverse commit…',
        onselect: () =>
          confirmAction({
            title: `Reverse ${short(commit.hash)}?`,
            text: 'Git adds a new commit that undoes this one (git revert). History is not rewritten.',
            label: 'Reverse commit',
            action: 'revert',
            success: `Reversed ${short(commit.hash)}`,
          }),
      },
      { label: 'Create patch', onselect: () => downloadWith(() => repoApi.downloadPatch(commit.hash)) },
      {
        label: 'Cherry pick…',
        disabled: isHead,
        reason: 'This is the current commit',
        onselect: () =>
          confirmAction({
            title: `Cherry-pick ${short(commit.hash)} onto ${target}?`,
            text: 'Git applies the changes of this commit as a new commit on the current branch.',
            label: 'Cherry pick',
            action: 'cherry-pick',
            success: `Cherry-picked ${short(commit.hash)}`,
          }),
      },
      { separator: true },
      { label: 'Copy SHA-1', onselect: () => copySha(commit.hash) },
    ];
  }

  function openMenu(x, y, commit = selected) {
    if (!commit) return;
    if (picked.length > 1 && picked.includes(commit.hash)) {
      menu = { x, y, items: multiMenuItems(pickedOldestFirst), label: `Actions for ${picked.length} commits` };
      return;
    }
    picked = [];
    menu = { x, y, items: menuItems(commit), label: `Actions for ${short(commit.hash)}` };
  }

  const rangeHashes = (from, to) => commits.slice(Math.min(from, to), Math.max(from, to) + 1).map((c) => c.hash);

  function onRowClick(event, index) {
    const hash = commits[index].hash;
    if (event.metaKey || event.ctrlKey) {
      // like Finder: the row already selected joins the selection
      const base = picked.length > 0 || !commits[cursor] ? picked : [commits[cursor].hash];
      picked = base.includes(hash) ? base.filter((h) => h !== hash) : [...base, hash];
      anchor = index;
    } else if (event.shiftKey) {
      picked = rangeHashes(anchor ?? cursor, index);
    } else {
      picked = [];
      anchor = index;
    }
    cursor = index;
    list.focus();
  }

  function openMenuAtRow() {
    const row = document.getElementById(`commit-${cursor}`);
    const rect = row?.getBoundingClientRect();
    if (rect) openMenu(rect.left + 120, rect.bottom);
  }

  function onRowContext(event, index) {
    event.preventDefault();
    cursor = index;
    openMenu(event.clientX, event.clientY, commits[index]);
  }

  const STEP = { j: 1, ArrowDown: 1, k: -1, ArrowUp: -1, PageDown: 15, PageUp: -15 };

  function onListKey(event) {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const last = commits.length - 1;
    if (event.shiftKey && (event.key === 'ArrowDown' || event.key === 'ArrowUp') && last >= 0) {
      anchor ??= cursor;
      cursor = Math.min(Math.max(cursor + (event.key === 'ArrowDown' ? 1 : -1), 0), last);
      picked = rangeHashes(anchor, cursor);
    } else if (event.key === 'Escape' && picked.length > 0) {
      picked = [];
      anchor = null;
      event.stopPropagation();
    } else if (Object.hasOwn(STEP, event.key)) {
      if (last >= 0) cursor = Math.min(Math.max(cursor + STEP[event.key], 0), last);
    } else if (event.key === 'Home') cursor = 0;
    else if (event.key === 'End') cursor = Math.max(last, 0);
    else if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey) || event.key === '.') openMenuAtRow();
    else if (event.key === 'Enter') document.getElementById('list-commit-files')?.focus();
    else return;
    event.preventDefault();
  }

  function reverse(hunk) {
    const file = selectedFile;
    const hash = details?.hash;
    if (!file || !hash) return;
    dialog = {
      kind: 'confirm',
      title: hunk ? 'Reverse this hunk?' : `Reverse ${file.path}?`,
      text: `The ${hunk ? 'hunk' : 'file changes'} from ${short(hash)} are undone in your working copy. Nothing is committed; review the result in Working copy.`,
      label: hunk ? 'Reverse hunk' : 'Reverse file',
      onconfirm: () =>
        run(
          () => repoApi.reverse({ hash, path: file.path, orig: file.orig ?? undefined, ...(hunk ? { index: hunk.index, id: hunk.id } : {}) }),
          hunk ? 'Hunk reversed into your working copy' : `${file.path} reversed into your working copy`,
        ),
    };
  }

  function submitDialog(event) {
    event.preventDefault();
    const d = dialog;
    const hash = selected?.hash;
    if (!hash) return;
    if (d.kind === 'tag') {
      if (!d.name.trim()) return;
      dialog = null;
      run(() => repoApi.commitAction('tag', { hash, name: d.name.trim(), message: d.message }), `Tagged ${d.name.trim()}`);
    } else if (d.kind === 'branch') {
      if (!d.name.trim()) return;
      dialog = null;
      run(() => repoApi.commitAction('branch', { hash, name: d.name.trim(), checkout: d.checkout }), `Created ${d.name.trim()}`);
    } else if (d.kind === 'reset') {
      const target = branch ?? 'HEAD';
      if (d.mode === 'hard' && d.confirmName !== target) {
        d.error = `Type ${target} exactly to confirm.`;
        return;
      }
      dialog = null;
      run(
        () => repoApi.commitAction('reset', { hash, mode: d.mode, confirm: true, confirmName: d.mode === 'hard' ? d.confirmName : undefined }),
        `Reset ${target} to ${short(hash)} (${d.mode})`,
      );
    }
  }

  function confirmDialog() {
    const { onconfirm } = dialog;
    dialog = null;
    onconfirm();
  }

  function formatDate(value) {
    const date = typeof value === 'number' ? new Date(value * 1000) : new Date(value);
    return date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  }

  function refLabel(ref) {
    return ref.type === 'head' ? 'HEAD' : ref.name;
  }

  $effect(() => {
    scope;
    showRemotes;
    untrack(() => load());
  });

  onMount(async () => {
    await loadRefs();
    await tick();
    list?.focus();
  });
</script>

<div class="history" class:no-refs={!viewPrefs.sidebar} id="main">
  {#if viewPrefs.sidebar}
  <aside class="refs" aria-label="Branches, remotes and tags">
    <section>
      <h2>Branches</h2>
      <ul>
        {#each branches ?? [] as b (b.name)}
          {@const items = branchMenuItems(b)}
          <li>
            <button
              type="button"
              class="ref-link"
              class:current={b.current}
              title={b.name}
              aria-haspopup="menu"
              onclick={() => jump(b.hash)}
              oncontextmenu={(e) => onRefContext(e, items, b.name)}
              onkeydown={(e) => onRefKey(e, items, b.name)}
            >
              <Icon name={b.current ? 'check' : 'git-branch'} size={14} /><span>{b.name}</span>
              {@render trackMark(trackOf.get(b.name))}
            </button>
          </li>
        {:else}
          <li class="none">No branches</li>
        {/each}
      </ul>
    </section>
    <section>
      <h2>Remotes</h2>
      <ul>
        {#each remoteBranches as b (b.name)}
          {@const items = remoteMenuItems(b)}
          <li class="with-action">
            <button
              type="button"
              class="ref-link"
              title={b.name}
              aria-haspopup="menu"
              onclick={() => jump(b.hash)}
              oncontextmenu={(e) => onRefContext(e, items, b.name)}
              onkeydown={(e) => onRefKey(e, items, b.name)}><Icon name="cloud" size={14} /><span>{b.name}</span></button
            >
            <button
              type="button"
              class="mini"
              disabled={busy}
              aria-label="Check out {b.name} as a local branch"
              title="Check out as a local branch"
              onclick={() => onswitch({ name: b.name, remote: true, local: localNameOf(b) })}>Checkout</button
            >
          </li>
        {:else}
          <li class="none">No remote branches. Fetch to update.</li>
        {/each}
      </ul>
    </section>
    <section>
      <h2>Tags</h2>
      <ul>
        {#each tags as t (t.name)}
          <li>
            <button type="button" class="ref-link" onclick={() => jump(t.hash)} title={t.subject}><Icon name="tag" size={14} /><span>{t.name}</span></button>
          </li>
        {:else}
          <li class="none">No tags</li>
        {/each}
      </ul>
    </section>
  </aside>
  {/if}

  <div class="main">
    <section class="log" aria-labelledby="log-title">
      <header class="toolbar">
        <h2 id="log-title" class="label">History <span class="count">{commits.length}{hasMore ? '+' : ''}</span></h2>
        {#if picked.length > 0}<span class="picked-note" role="status">{picked.length} commit{picked.length === 1 ? '' : 's'} selected</span>{/if}
        <label class="inline">
          <span class="sr-only">Branches to show</span>
          <select bind:value={scope}>
            <option value="all">All branches</option>
            <option value="current">Current branch</option>
          </select>
        </label>
        <label class="inline check">
          <input type="checkbox" bind:checked={showRemotes} disabled={scope === 'current'} /> Show remote branches
        </label>
        <label class="inline jump">
          <span class="sr-only">Jump to a branch or tag</span>
          <select onchange={(e) => (jump(e.currentTarget.value), (e.currentTarget.value = ''))}>
            <option value="">Jump to…</option>
            {#each jumpTargets as [group, entries]}
              {#if entries.length > 0}
                <optgroup label={group}>
                  {#each entries as [name, hash]}<option value={hash}>{name}</option>{/each}
                </optgroup>
              {/if}
            {/each}
          </select>
        </label>
      </header>
      <div class="columns" aria-hidden="true">
        <span class="c-desc">Description</span><span class="c-author">Author</span><span class="c-date">Date</span><span class="c-sha">Commit</span>
      </div>
      <ul
        bind:this={list}
        id="list-history"
        class="rows"
        role="listbox"
        tabindex="0"
        aria-labelledby="log-title"
        aria-multiselectable="true"
        aria-activedescendant={commits.length > 0 ? `commit-${cursor}` : undefined}
        aria-busy={loading}
        onkeydown={onListKey}
      >
        {#each commits as commit, index (commit.hash)}
          {@const row = layout.rows[index]}
          <!-- svelte-ignore a11y_click_events_have_key_events, a11y_interactive_supports_focus -->
          <li
            id="commit-{index}"
            class="row"
            class:sel={index === cursor}
            class:picked={picked.includes(commit.hash)}
            class:head={commit.hash === headHash}
            role="option"
            aria-selected={picked.length > 0 ? picked.includes(commit.hash) : index === cursor}
            onclick={(e) => onRowClick(e, index)}
            onmousedown={(e) => e.shiftKey && e.preventDefault()}
            oncontextmenu={(e) => onRowContext(e, index)}
          >
            <CommitGraph {row} columns={layout.width} head={commit.hash === headHash} />
            <span class="c-desc">
              {#each commit.refs.filter((r) => (r.type !== 'head' || !commit.refs.some((x) => x.current)) && (r.type === 'tag' ? viewPrefs.tagLabels : viewPrefs.branchLabels)) as ref (ref.type + refLabel(ref))}
                <span class="badge {ref.type}" class:current={ref.current}>
                  <Icon name={ref.type === 'tag' ? 'tag' : ref.type === 'remote' ? 'cloud' : 'git-branch'} size={12} />{refLabel(ref)}
                  {#if ref.type === 'branch'}{@render trackMark(trackOf.get(ref.name), true)}{/if}
                </span>
              {/each}
              {#if ai[commit.hash]}
                {@const info = ai[commit.hash]}
                <span class="badge ai" class:estimated={info.confidence === 'estimated'} title="AI: {aiName(info)}">AI<span class="sr-only">: {aiName(info)}</span></span>
              {/if}
              <span class="subject">{commit.subject}</span>
            </span>
            <span class="c-author" title={commit.email}>{commit.author}</span>
            <span class="c-date">{formatDate(commit.time)}</span>
            <code class="c-sha">{#if picked.includes(commit.hash)}<span class="pick" aria-hidden="true"><Icon name="check" size={12} /></span>{/if}{short(commit.hash)}</code>
          </li>
        {:else}
          <li class="empty" role="presentation">{loading ? 'Loading…' : loadError || 'No commits yet.'}</li>
        {/each}
        {#if hasMore}
          <li class="more" role="presentation">
            <button class="btn small" type="button" disabled={loading} onclick={() => load({ append: true })}>Load {PAGE} more</button>
          </li>
        {/if}
      </ul>
    </section>

    <div class="bottom">
      <div class="details-col">
        <section class="meta" aria-label="Commit details">
          {#if details}
            <header class="meta-head">
              <p class="meta-subject">{details.message.split('\n')[0]}</p>
              <button
                class="btn small"
                type="button"
                aria-haspopup="menu"
                onclick={(e) => {
                  const r = e.currentTarget.getBoundingClientRect();
                  openMenu(r.left, r.bottom + 4);
                }}><Icon name="dots-three" size={16} />Actions</button
              >
            </header>
            <dl>
              <dt>Commit</dt>
              <dd class="sha-line"><code>{details.hash}</code><button class="mini" type="button" onclick={() => copySha(details.hash)}>Copy</button></dd>
              <dt>Parents</dt>
              <dd>
                {#each details.parents as p (p)}<button class="link" type="button" onclick={() => jump(p)}><code>{short(p)}</code></button>{' '}{:else}None (first commit){/each}
              </dd>
              <dt>Author</dt>
              <dd>{details.author.name} &lt;{details.author.email}&gt;</dd>
              <dt>Date</dt>
              <dd>{formatDate(details.author.date)}</dd>
              {#if details.committer.name !== details.author.name || details.committer.email !== details.author.email}
                <dt>Committer</dt>
                <dd>{details.committer.name} &lt;{details.committer.email}&gt;</dd>
              {/if}
              {#if ai[details.hash]}
                {@const info = ai[details.hash]}
                <dt>AI</dt>
                <dd>
                  <code>{info.model ?? 'model not recorded'}</code>
                  <span class="ai-source">· {info.agent}, {aiSource(info)}</span>
                </dd>
              {/if}
            </dl>
            {#if details.message.includes('\n')}
              <pre class="body">{details.message.split('\n').slice(1).join('\n').trim()}</pre>
            {/if}
          {:else}
            <p class="none">{detailsError || (commits.length ? 'Loading commit…' : 'Select a commit.')}</p>
          {/if}
        </section>
        <Panel
          id="commit-files"
          title="Changed files"
          items={files}
          cursor={fileCursor}
          empty={details ? 'No file changes in this commit.' : '—'}
          onmove={(i) => (fileCursor = i)}
          onfocus={() => {}}
        >
          {#snippet row(file)}
            <span class="st st-{file.status}" aria-hidden="true">{file.status}</span>
            <span class="path" title={file.orig ? `${file.orig} → ${file.path}` : file.path}>
              {#if file.orig}<span class="dir">{file.orig} → </span>{/if}{file.path}
            </span>
            <span class="sr-only">{STATUS_NAMES[file.status] ?? file.status}</span>
          {/snippet}
        </Panel>
      </div>
      <section class="diff-card" aria-label="File changes in the selected commit">
        <DiffView
          title={fileDiff.title}
          sub={fileDiff.sub}
          text={fileDiff.text}
          truncated={fileDiff.truncated}
          loading={fileDiff.loading}
          error={fileDiff.error}
          empty="Select a file to see its changes."
          hunks={fileDiff.hunks}
          hunkActions={[{ action: 'reverse', label: 'Reverse hunk' }]}
          onhunk={(_, hunk) => reverse(hunk)}
          {busy}
        >
          {#snippet actions()}
            <button class="btn small" type="button" disabled={!selectedFile || selectedFile.status === 'D' || !details} onclick={() => onblame?.({ path: selectedFile.path, hash: details.hash })}>Blame</button>
            <button class="btn small" type="button" disabled={busy || fileDiff.hunks.length === 0} onclick={() => reverse(null)}>Reverse file</button>
          {/snippet}
        </DiffView>
      </section>
    </div>
  </div>
</div>

{#if menu}
  <ContextMenu x={menu.x} y={menu.y} items={menu.items} label={menu.label} onclose={() => (menu = null)} />
{/if}

{#if rebaseBase}
  <RebaseEditor
    {repoApi}
    base={rebaseBase}
    marked={rebaseMarked}
    onclose={() => ((rebaseBase = null), (rebaseMarked = []))}
    ondone={(text, kind) => {
      rebaseBase = null;
      rebaseMarked = [];
      picked = [];
      onnotice?.(kind, text);
      onchanged?.();
      refresh();
    }}
    {onunauthorized}
  />
{/if}

{#snippet trackMark(track, inBadge = false)}
  {#if track && (track.ahead > 0 || track.behind > 0 || track.gone)}
    <span class="track" class:in-badge={inBadge} title="{trackText(track)}{track.upstream ? ` (${track.upstream})` : ''}">
      {#if track.gone}gone{:else}{#if track.behind > 0}<span>{track.behind}↓</span>{/if}{#if track.ahead > 0}<span>{track.ahead}↑</span>{/if}{/if}
      <span class="sr-only">{trackText(track)}</span>
    </span>
  {/if}
{/snippet}

{#if branchDialog}
  <BranchDialogs
    dialog={{ ...branchDialog, current: branch }}
    {repoApi}
    {remoteBranches}
    onclose={() => (branchDialog = null)}
    ondone={(message) => {
      branchDialog = null;
      onnotice?.('ok', message);
      onchanged?.();
      refresh();
    }}
  />
{/if}

{#if dialog}
  <Dialog title={dialog.title} onclose={() => (dialog = null)}>
    {#if dialog.kind === 'confirm'}
      <p class="dialog-text">{dialog.text}</p>
      <div class="dialog-actions">
        <button class="btn" type="button" onclick={() => (dialog = null)}>Cancel</button>
        <button class="btn {dialog.danger ? 'danger' : 'primary'}" type="button" onclick={confirmDialog}>{dialog.label}</button>
      </div>
    {:else if dialog.kind === 'copy'}
      <p class="dialog-text">The clipboard is not available here. Select the text and copy it.</p>
      <input class="field mono-field" type="text" readonly value={dialog.value} onfocus={(e) => e.currentTarget.select()} />
      <div class="dialog-actions spaced"><button class="btn" type="button" onclick={() => (dialog = null)}>Close</button></div>
    {:else}
      <form onsubmit={submitDialog} novalidate class="form">
        {#if dialog.kind === 'tag'}
          <div class="field-row">
            <label class="field-label" for="tag-name">Tag name</label>
            <input id="tag-name" class="field mono-field" type="text" bind:value={dialog.name} required placeholder="v1.2.0" autocomplete="off" spellcheck="false" />
          </div>
          <div class="field-row">
            <label class="field-label" for="tag-message">Message (optional)</label>
            <textarea id="tag-message" class="field" rows="3" bind:value={dialog.message} aria-describedby="tag-help"></textarea>
            <p class="field-help" id="tag-help">With a message git creates an annotated tag; without one, a lightweight tag.</p>
          </div>
        {:else if dialog.kind === 'branch'}
          <div class="field-row">
            <label class="field-label" for="branch-name">Branch name</label>
            <input id="branch-name" class="field mono-field" type="text" bind:value={dialog.name} required placeholder="feature/short-name" autocomplete="off" spellcheck="false" />
          </div>
          <label class="check"><input type="checkbox" bind:checked={dialog.checkout} /> Check out the new branch</label>
        {:else if dialog.kind === 'reset'}
          <fieldset class="modes">
            <legend class="field-label">Mode</legend>
            {#each RESET_MODES as [value, label, help]}
              <label class="mode" class:on={dialog.mode === value}>
                <input type="radio" name="reset-mode" {value} bind:group={dialog.mode} />
                <span><strong>{label}</strong> {help}</span>
              </label>
            {/each}
          </fieldset>
          {#if dialog.mode === 'hard'}
            <div class="field-row">
              <label class="field-label" for="reset-confirm">Type <code>{branch ?? 'HEAD'}</code> to confirm</label>
              <input
                id="reset-confirm"
                class="field mono-field"
                type="text"
                bind:value={dialog.confirmName}
                autocomplete="off"
                spellcheck="false"
                aria-invalid={dialog.error ? 'true' : undefined}
                aria-describedby={dialog.error ? 'reset-error' : undefined}
              />
              {#if dialog.error}<p class="field-error" id="reset-error">{dialog.error}</p>{/if}
            </div>
          {/if}
        {/if}
        <div class="dialog-actions">
          <button class="btn" type="button" onclick={() => (dialog = null)}>Cancel</button>
          <button class="btn {dialog.kind === 'reset' && dialog.mode === 'hard' ? 'danger' : 'primary'}" type="submit">
            {dialog.kind === 'tag' ? 'Create tag' : dialog.kind === 'branch' ? 'Create branch' : 'Reset'}
          </button>
        </div>
      </form>
    {/if}
  </Dialog>
{/if}

<style>
  .history {
    display: grid;
    grid-template-columns: 220px minmax(0, 1fr);
    gap: 12px;
    min-height: 0;
    min-width: 0;
    padding: 12px;
  }
  .history.no-refs {
    grid-template-columns: minmax(0, 1fr);
  }
  .bottom,
  .details-col,
  .meta,
  .diff-card {
    min-width: 0;
  }
  .refs {
    min-height: 0;
    overflow-y: auto;
    padding: 12px 8px;
    border: 1px solid var(--hairline);
    border-radius: var(--r-lg);
    background: var(--card);
  }
  .refs section + section {
    margin-top: 14px;
  }
  h2,
  .label {
    padding: 0 8px 4px;
    color: var(--ink);
    font-size: 11px;
    font-weight: 600;
    letter-spacing: 0.88px;
    text-transform: uppercase;
  }
  .refs ul {
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .ref-link {
    display: flex;
    align-items: center;
    gap: 6px;
    width: 100%;
    min-height: 28px;
    padding: 2px 8px;
    border: 0;
    border-radius: var(--r-sm);
    background: transparent;
    color: var(--body);
    font: 400 13px var(--mono);
    font-variant-ligatures: none;
    text-align: left;
    cursor: pointer;
    transition: background-color var(--ease);
  }
  .ref-link span {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .ref-link:hover {
    background: var(--hairline-soft);
    color: var(--ink);
  }
  .ref-link.current {
    color: var(--ink);
    font-weight: 500;
  }
  .with-action {
    display: flex;
    align-items: center;
  }
  .with-action .ref-link {
    flex: 1;
    min-width: 0;
  }
  .mini {
    flex: none;
    min-height: 24px;
    padding: 0 8px;
    border: 1px solid var(--hairline-strong);
    border-radius: var(--r-xs);
    background: var(--card);
    color: var(--body);
    font-size: 11px;
    font-weight: 500;
    cursor: pointer;
  }
  .mini:hover:not(:disabled) {
    color: var(--ink);
    border-color: var(--control-border);
  }
  .none {
    padding: 4px 8px;
    color: var(--muted);
    font-size: 13px;
  }

  .main {
    display: grid;
    grid-template-rows: minmax(220px, 1fr) minmax(0, 1fr);
    gap: 12px;
    min-height: 0;
    min-width: 0;
  }
  .log,
  .meta,
  .diff-card {
    display: flex;
    flex-direction: column;
    min-height: 0;
    border: 1px solid var(--hairline);
    border-radius: var(--r-lg);
    background: var(--card);
    overflow: hidden;
  }
  .log:focus-within {
    border-color: var(--ink);
  }
  .toolbar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px 16px;
    min-height: 44px;
    padding: 6px 12px 6px 8px;
    border-bottom: 1px solid var(--hairline);
  }
  .toolbar .label {
    padding-bottom: 0;
  }
  .count {
    color: var(--muted);
    font: 400 12px var(--mono);
    letter-spacing: 0;
  }
  .inline {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    color: var(--body);
    font-size: 13px;
  }
  .jump {
    margin-left: auto;
  }
  select {
    height: 32px;
    padding: 0 8px;
    border: 1px solid var(--control-border);
    border-radius: var(--r-sm);
    background: var(--card);
    color: var(--ink);
    font: inherit;
    font-size: 13px;
  }
  .columns,
  .row {
    display: grid;
    grid-template-columns: minmax(0, 1fr) 150px 160px 72px;
    align-items: center;
    column-gap: 12px;
  }
  .columns {
    padding: 4px 12px 4px 16px;
    border-bottom: 1px solid var(--hairline-soft);
    color: var(--muted);
    font-size: 11px;
    font-weight: 600;
    letter-spacing: 0.88px;
    text-transform: uppercase;
  }
  .rows {
    flex: 1;
    min-height: 0;
    margin: 0;
    padding: 0 0 4px;
    overflow-y: auto;
    list-style: none;
    outline: none;
  }
  .row {
    grid-template-columns: auto minmax(0, 1fr) 150px 160px 72px;
    height: 30px;
    padding: 0 12px 0 8px;
    cursor: default;
    transition: background-color var(--ease);
  }
  .columns {
    grid-template-columns: minmax(0, 1fr) 150px 160px 72px;
  }
  .row:hover,
  .row.sel {
    background: var(--hairline-soft);
  }
  .log:focus-within .row.sel {
    background: var(--hairline);
  }
  .row.sel {
    position: relative;
  }
  .row.picked,
  .log:focus-within .row.picked {
    background: var(--surface-strong);
  }
  .picked-note {
    color: var(--ink);
    font-size: 12px;
    font-weight: 500;
  }
  .pick {
    display: inline-flex;
    margin-right: 4px;
    color: var(--ink);
    vertical-align: -1px;
  }
  .rows:focus-visible .row.sel::before {
    content: '';
    position: absolute;
    inset: 0 auto 0 0;
    width: 3px;
    background: var(--ink);
  }
  .c-desc {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    overflow: hidden;
  }
  .subject {
    min-width: 0;
    overflow: hidden;
    color: var(--ink);
    font-size: 13px;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .row.head .subject {
    font-weight: 500;
  }
  .badge {
    display: inline-flex;
    flex: none;
    align-items: center;
    gap: 3px;
    max-width: 180px;
    overflow: hidden;
    padding: 0 6px;
    border: 1px solid var(--hairline-strong);
    border-radius: var(--r-xs);
    color: var(--body);
    font: 400 11px/18px var(--mono);
    font-variant-ligatures: none;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .track {
    display: inline-flex;
    flex: none;
    gap: 4px;
    margin-left: auto;
    padding: 0 5px;
    border-radius: var(--r-xs);
    background: var(--hairline-soft);
    color: var(--body);
    font: 500 11px/16px var(--mono);
    font-variant-numeric: tabular-nums;
  }
  .track.in-badge {
    margin-left: 4px;
    padding: 0 4px;
    background: var(--hairline);
    color: var(--ink);
  }
  .badge.ai {
    font-family: var(--sans);
    letter-spacing: 0.4px;
  }
  .badge.ai.estimated {
    border-style: dashed;
  }
  .ai-source {
    color: var(--muted);
    font-size: 12px;
  }
  .badge.current {
    border-color: var(--ink);
    color: var(--ink);
    font-weight: 500;
  }
  .c-author,
  .c-date {
    overflow: hidden;
    color: var(--body);
    font-size: 12px;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .c-date {
    font-variant-numeric: tabular-nums;
  }
  .c-sha {
    color: var(--muted);
    font-size: 12px;
  }
  .empty {
    padding: 12px 16px;
    color: var(--muted);
  }
  .more {
    display: flex;
    justify-content: center;
    padding: 10px;
  }

  .bottom {
    display: grid;
    grid-template-columns: minmax(280px, 0.85fr) minmax(0, 1.15fr);
    gap: 12px;
    min-height: 0;
  }
  .details-col {
    display: grid;
    grid-template-rows: minmax(0, auto) minmax(120px, 1fr);
    gap: 12px;
    min-height: 0;
  }
  .meta {
    max-height: 260px;
    overflow-y: auto;
    padding: 12px 16px;
    display: block;
  }
  .meta-head {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 12px;
    margin-bottom: 8px;
  }
  .meta-subject {
    color: var(--ink);
    font-weight: 500;
  }
  dl {
    display: grid;
    grid-template-columns: 84px minmax(0, 1fr);
    gap: 4px 12px;
    margin: 0;
    font-size: 13px;
  }
  dt {
    color: var(--muted);
  }
  dd {
    margin: 0;
    min-width: 0;
    color: var(--ink);
    overflow-wrap: anywhere;
  }
  dd code {
    font-size: 12px;
  }
  .sha-line {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .sha-line code {
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .link {
    padding: 0;
    border: 0;
    background: none;
    color: var(--ink);
    text-decoration: underline;
    text-underline-offset: 2px;
    cursor: pointer;
  }
  .body {
    margin: 10px 0 0;
    padding-top: 10px;
    border-top: 1px solid var(--hairline-soft);
    color: var(--body);
    font: 400 13px/1.5 var(--sans);
    white-space: pre-wrap;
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
  .st-D {
    color: var(--error-text);
  }
  .path {
    min-width: 0;
    color: var(--ink);
    font: 400 13px var(--mono);
    font-variant-ligatures: none;
    overflow-wrap: anywhere;
  }
  .dir {
    color: var(--muted);
  }

  .form {
    display: grid;
    gap: 16px;
  }
  .field-row {
    display: grid;
    gap: 6px;
  }
  .mono-field {
    font-family: var(--mono);
    font-size: 13px;
  }
  .check {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    color: var(--ink);
  }
  .modes {
    display: grid;
    gap: 6px;
    margin: 0;
    padding: 0;
    border: 0;
  }
  .mode {
    display: flex;
    gap: 10px;
    padding: 10px 12px;
    border: 1px solid var(--hairline-strong);
    border-radius: var(--r-md);
    cursor: pointer;
  }
  .mode.on {
    border-color: var(--ink);
  }
  .mode strong {
    color: var(--ink);
    font-weight: 600;
  }
  .spaced {
    margin-top: 16px;
  }
  .field-label code {
    color: var(--ink);
  }

  @media (max-width: 1199px) {
    .history {
      grid-template-columns: minmax(0, 1fr);
    }
    .refs {
      display: none;
    }
  }
  @media (max-width: 1023px) {
    .row {
      grid-template-columns: auto minmax(0, 1fr) 140px 64px;
    }
    .columns {
      grid-template-columns: minmax(0, 1fr) 140px 64px;
    }
    .c-author {
      display: none;
    }
    .bottom {
      grid-template-columns: minmax(0, 1fr);
    }
  }
  @media (max-width: 899px) {
    .history {
      overflow-y: auto;
      padding: 8px;
    }
    .main {
      grid-template-rows: 55dvh auto;
    }
    .bottom {
      min-height: auto;
    }
    .details-col {
      grid-template-rows: auto 260px;
    }
    .diff-card {
      height: 60dvh;
    }
    .row {
      grid-template-columns: auto minmax(0, 1fr) 64px;
      height: 44px;
    }
    .columns {
      grid-template-columns: minmax(0, 1fr) 64px;
    }
    .c-date {
      display: none;
    }
    select {
      height: 44px;
    }
    .jump {
      margin-left: 0;
    }
    .mini,
    .link {
      min-height: 44px;
      min-width: 44px;
    }
  }
</style>
