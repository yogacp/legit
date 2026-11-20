<script>
  import { onMount, tick } from 'svelte';
  import Dialog from './Dialog.svelte';
  import Icon from './Icon.svelte';
  import { errorText } from './lib/api.js';

  // marked: commits selected in History; a bar applies one action to all of them
  let { repoApi, base, marked = [], onclose, ondone, onunauthorized } = $props();

  const ACTIONS = [
    ['pick', 'Pick', 'Keep the commit as it is'],
    ['reword', 'Reword', 'Keep it and change the message'],
    ['edit', 'Edit', 'Stop at this commit so you can change it'],
    ['squash', 'Squash', 'Meld into the commit above and combine the messages'],
    ['fixup', 'Fixup', 'Meld into the commit above and drop this message'],
    ['drop', 'Drop', 'Remove the commit'],
  ];
  const MELD = new Set(['squash', 'fixup']);

  let plan = $state(null);
  let loadError = $state('');
  let rows = $state([]);
  let submitting = $state(false);
  let submitError = $state('');
  let dragFrom = $state(null);
  let dropAt = $state(null);
  let list = $state();
  let confirmDiscard = $state(false);

  // Escape or Cancel must not throw away a plan the user spent time on
  function requestClose(event) {
    if (unchanged || confirmDiscard) {
      if (!event) onclose();
      return;
    }
    event?.preventDefault();
    confirmDiscard = true;
    tick().then(() => document.getElementById('rebase-keep-editing')?.focus());
  }

  const short = (hash) => hash.slice(0, 7);

  // For each kept row that starts a chain: which rows meld into it and whether a message is needed
  const chains = $derived.by(() => {
    const result = new Map();
    const kept = rows.map((row, index) => ({ row, index })).filter(({ row }) => row.action !== 'drop');
    for (let i = 0; i < kept.length; i += 1) {
      if (MELD.has(kept[i].row.action)) continue;
      const members = [];
      let j = i + 1;
      while (j < kept.length && MELD.has(kept[j].row.action)) members.push(kept[j++]);
      const hasSquash = members.some(({ row }) => row.action === 'squash');
      result.set(kept[i].index, { members, hasSquash, needsMessage: hasSquash || kept[i].row.action === 'reword' });
    }
    return result;
  });

  const markedCount = $derived(rows.filter((row) => marked.includes(row.hash)).length);

  function markAll(action) {
    for (const row of rows) if (marked.includes(row.hash)) row.action = action;
  }

  const firstKept = $derived(rows.find((row) => row.action !== 'drop'));
  const orphanMeld = $derived(firstKept && MELD.has(firstKept.action) ? firstKept : null);
  const resultCount = $derived(rows.filter((row) => row.action !== 'drop' && !MELD.has(row.action)).length);
  const pushedCount = $derived(rows.filter((row) => row.pushed).length);
  const unchanged = $derived(rows.every((row, i) => row.action === 'pick' && plan?.commits[i]?.hash === row.hash));

  function defaultMessage(index) {
    const chain = chains.get(index);
    const head = rows[index];
    if (!chain?.hasSquash) return head.message;
    return [head, ...chain.members.filter(({ row }) => row.action === 'squash').map(({ row }) => row)].map((row) => row.message).join('\n\n');
  }

  const finalMessage = (index) => (rows[index].edited ? rows[index].draft : defaultMessage(index));

  const errors = $derived.by(() => {
    const found = {};
    if (orphanMeld) found[orphanMeld.hash] = 'Nothing above to meld into. Pick or reword this commit, or move it down.';
    for (const [index, chain] of chains) {
      if (chain.needsMessage && finalMessage(index).trim() === '') found[rows[index].hash] = 'Enter a commit message.';
    }
    if (firstKept === undefined && rows.length > 0) found._all = 'Keep at least one commit.';
    return found;
  });

  const blocked = $derived(
    !plan ? 'Loading…' : plan.busy ? 'Finish or abort the operation in progress first.' : plan.dirty ? 'Commit or stash your changes first; interactive rebase needs a clean working copy.' : plan.merges > 0 ? 'This range contains merge commits, which interactive rebase here does not rewrite.' : '',
  );
  const canStart = $derived(!blocked && !submitting && Object.keys(errors).length === 0 && !unchanged);

  function move(from, to) {
    if (to < 0 || to >= rows.length || from === to) return;
    const next = [...rows];
    const [row] = next.splice(from, 1);
    next.splice(to, 0, row);
    rows = next;
  }

  async function moveAndFocus(from, to) {
    move(from, to);
    await tick();
    document.getElementById(`rebase-action-${Math.max(0, Math.min(to, rows.length - 1))}`)?.focus();
  }

  function onRowKey(event, index) {
    if (!event.altKey || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return;
    event.preventDefault();
    moveAndFocus(index, index + (event.key === 'ArrowUp' ? -1 : 1));
  }

  function onDragStart(event, index) {
    dragFrom = index;
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', rows[index].hash);
  }

  function onDragOver(event, index) {
    if (dragFrom === null) return;
    event.preventDefault();
    const rect = event.currentTarget.getBoundingClientRect();
    dropAt = event.clientY < rect.top + rect.height / 2 ? index : index + 1;
  }

  function onDrop(event) {
    event.preventDefault();
    if (dragFrom !== null && dropAt !== null) move(dragFrom, dropAt > dragFrom ? dropAt - 1 : dropAt);
    dragFrom = null;
    dropAt = null;
  }

  function onInput(index, value) {
    rows[index].draft = value;
    rows[index].edited = true;
  }

  async function start(event) {
    event.preventDefault();
    if (!canStart) return;
    submitting = true;
    submitError = '';
    const steps = rows.map((row, index) => ({
      hash: row.hash,
      action: row.action,
      ...(chains.get(index)?.needsMessage ? { message: finalMessage(index) } : {}),
    }));
    try {
      const result = await repoApi.rebase(plan.base.hash, steps);
      const text =
        result.stopped === 'edit'
          ? 'Rebase stopped at a commit to edit. Change and stage files, then Amend and continue.'
          : result.stopped === 'conflict'
            ? 'Rebase stopped on a conflict. Resolve it, then continue.'
            : `Rebased ${plan.branch}: ${rows.length} commits became ${resultCount}`;
      ondone?.(text, result.stopped === 'conflict' ? 'error' : 'ok');
    } catch (error) {
      if (error.status === 401) return onunauthorized?.();
      submitError = errorText(error);
    } finally {
      submitting = false;
    }
  }

  onMount(async () => {
    try {
      plan = await repoApi.rebasePlan(base);
      rows = plan.commits.map((commit) => ({ ...commit, action: 'pick', draft: commit.message, edited: false }));
      await tick();
      document.getElementById('rebase-action-0')?.focus();
    } catch (error) {
      if (error.status === 401) return onunauthorized?.();
      loadError = errorText(error);
    }
  });
</script>

<Dialog title={plan ? `Interactive rebase of ${plan.branch}` : 'Interactive rebase'} {onclose} oncancel={requestClose} xl>
  <form onsubmit={start} novalidate class="editor">
    {#if loadError}
      <p class="field-error" role="alert">{loadError}</p>
    {:else if plan}
      <p class="lead">
        Rewrites the {rows.length} commit{rows.length === 1 ? '' : 's'} after <code>{short(plan.base.hash)}</code> {plan.base.subject}, oldest first.
        Drag a row, use its arrows, or press <kbd>Alt ↑</kbd> / <kbd>Alt ↓</kbd> to change the order.
      </p>
      {#if blocked}
        <p class="notice-block" role="alert"><Icon name="warning" size={16} />{blocked}</p>
      {:else if pushedCount > 0}
        <p class="notice-block" role="note">
          <Icon name="warning" size={16} />{pushedCount} of these commit{pushedCount === 1 ? ' is' : 's are'} already on the remote. After the rebase, publish the result with
          Push → Force push (with lease); anyone who pulled them has to reset.
        </p>
      {/if}

      {#if markedCount > 0}
        <div class="marked-bar" role="group" aria-label="Commits selected in History">
          <span>{markedCount} commit{markedCount === 1 ? '' : 's'} selected in History, highlighted below. Set them all to:</span>
          {#each [['squash', 'Squash'], ['fixup', 'Fixup'], ['drop', 'Drop'], ['pick', 'Pick']] as [action, label]}
            <button class="btn small" type="button" onclick={() => markAll(action)}>{label}</button>
          {/each}
        </div>
      {/if}

      <ol class="rows" bind:this={list} ondragover={(e) => dragFrom !== null && e.preventDefault()} ondrop={onDrop} aria-label="Commits to rebase, oldest first">
        {#each rows as row, index (row.hash)}
          {@const chain = chains.get(index)}
          {@const error = errors[row.hash]}
          <!-- The row only adds Alt+Arrow and mouse dragging on top of the up/down buttons inside it -->
          <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
          <li
            class="row"
            class:dropped={row.action === 'drop'}
            class:meld={MELD.has(row.action)}
            class:drop-before={dropAt === index}
            class:drop-after={dropAt === rows.length && index === rows.length - 1}
            class:dragging={dragFrom === index}
            class:marked={marked.includes(row.hash)}
            draggable="true"
            ondragstart={(e) => onDragStart(e, index)}
            ondragover={(e) => onDragOver(e, index)}
            ondragend={() => ((dragFrom = null), (dropAt = null))}
            onkeydown={(e) => onRowKey(e, index)}
          >
            <div class="line">
              <span class="grip" aria-hidden="true">⋮⋮</span>
              <span class="order">
                <button type="button" class="arrow" disabled={index === 0} aria-label="Move {row.subject} up" onclick={() => moveAndFocus(index, index - 1)}>
                  <Icon name="arrow-up" size={14} />
                </button>
                <button type="button" class="arrow" disabled={index === rows.length - 1} aria-label="Move {row.subject} down" onclick={() => moveAndFocus(index, index + 1)}>
                  <Icon name="arrow-down" size={14} />
                </button>
              </span>
              <label class="sr-only" for="rebase-action-{index}">Action for {row.subject}</label>
              <select
                id="rebase-action-{index}"
                class="action action-{row.action}"
                bind:value={row.action}
                aria-describedby={error ? `rebase-error-${index}` : undefined}
                aria-invalid={error ? 'true' : undefined}
              >
                {#each ACTIONS as [value, label, hint]}<option {value} title={hint}>{label}</option>{/each}
              </select>
              <code class="sha">{row.short}</code>
              <span class="subject">{row.subject}</span>
              {#if row.pushed}<span class="tag">on remote</span>{/if}
            </div>
            {#if chain?.needsMessage}
              <div class="message">
                <label class="field-label" for="rebase-message-{index}">
                  {chain.hasSquash ? `Message for the combined commit (${chain.members.length + 1} commits)` : 'New message'}
                </label>
                <textarea
                  id="rebase-message-{index}"
                  class="field"
                  rows={Math.min(8, Math.max(3, finalMessage(index).split('\n').length + 1))}
                  value={finalMessage(index)}
                  oninput={(e) => onInput(index, e.currentTarget.value)}
                  aria-invalid={error ? 'true' : undefined}
                  aria-describedby={error ? `rebase-error-${index}` : undefined}
                ></textarea>
              </div>
            {/if}
            {#if error}<p class="field-error row-error" id="rebase-error-{index}">{error}</p>{/if}
          </li>
        {/each}
      </ol>
      {#if errors._all}<p class="field-error">{errors._all}</p>{/if}
    {:else}
      <p class="lead">Loading commits…</p>
    {/if}

    {#if submitError}<p class="field-error" role="alert">{submitError}</p>{/if}
    {#if confirmDiscard}
      <div class="notice-block discard" role="alert">
        <span>Discard this rebase plan? Nothing has been changed in the repository yet.</span>
        <span class="discard-actions">
          <button id="rebase-keep-editing" class="btn small" type="button" onclick={() => (confirmDiscard = false)}>Keep editing</button>
          <button class="btn small danger" type="button" onclick={onclose}>Discard plan</button>
        </span>
      </div>
    {/if}
    <div class="footer">
      <p class="summary" aria-live="polite">
        {#if plan && !loadError}{rows.length} commit{rows.length === 1 ? '' : 's'} → {resultCount} commit{resultCount === 1 ? '' : 's'}{unchanged ? ' (no changes yet)' : ''}{/if}
      </p>
      <div class="dialog-actions">
        <button class="btn" type="button" onclick={() => requestClose()}>Cancel</button>
        <button class="btn primary" type="submit" disabled={!canStart} aria-busy={submitting}>Start rebase</button>
      </div>
    </div>
  </form>
</Dialog>

<style>
  .editor {
    display: grid;
    gap: 14px;
  }
  .lead {
    margin-top: -6px;
  }
  .lead code {
    color: var(--ink);
  }
  .notice-block {
    display: flex;
    gap: 8px;
    align-items: flex-start;
    padding: 10px 12px;
    border: 1px solid var(--hairline-strong);
    border-radius: var(--r-md);
    background: var(--canvas-soft);
    color: var(--ink);
  }
  .discard {
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
  }
  .discard-actions {
    display: flex;
    gap: 6px;
  }
  .rows {
    display: grid;
    gap: 6px;
    max-height: min(56dvh, 560px);
    margin: 0;
    padding: 2px;
    overflow-y: auto;
    list-style: none;
  }
  .row {
    position: relative;
    padding: 6px 10px 6px 6px;
    border: 1px solid var(--hairline);
    border-radius: var(--r-md);
    background: var(--card);
    transition: background-color var(--ease);
  }
  .row:focus-within {
    border-color: var(--control-border);
  }
  .row.dragging {
    opacity: 0.5;
  }
  .row.drop-before::before,
  .row.drop-after::after {
    content: '';
    position: absolute;
    left: 0;
    right: 0;
    height: 2px;
    background: var(--ink);
  }
  .row.drop-before::before {
    top: -5px;
  }
  .row.drop-after::after {
    bottom: -5px;
  }
  .marked-bar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px 8px;
    margin-bottom: 12px;
    font-size: 13px;
  }
  .marked-bar span {
    margin-right: 4px;
  }
  .row.marked {
    box-shadow: inset 3px 0 0 var(--brand);
  }
  .row.meld {
    margin-left: 28px;
  }
  .row.dropped .subject,
  .row.dropped .sha {
    color: var(--muted);
    text-decoration: line-through;
  }
  .line {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
  }
  .grip {
    flex: none;
    width: 14px;
    color: var(--muted);
    font-size: 12px;
    letter-spacing: -2px;
    cursor: grab;
  }
  .order {
    display: inline-flex;
    flex: none;
    gap: 2px;
  }
  .arrow {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 28px;
    height: 28px;
    padding: 0;
    border: 1px solid transparent;
    border-radius: var(--r-sm);
    background: transparent;
    color: var(--ink);
    cursor: pointer;
  }
  .arrow:hover:not(:disabled) {
    background: var(--hairline-soft);
  }
  .arrow:disabled {
    opacity: 0.3;
    cursor: not-allowed;
  }
  .action {
    flex: none;
    width: 108px;
    height: 32px;
    padding: 0 8px;
    border: 1px solid var(--control-border);
    border-radius: var(--r-sm);
    background: var(--card);
    color: var(--ink);
    font: 500 13px var(--sans);
  }
  .action-drop {
    color: var(--error-text);
  }
  .sha {
    flex: none;
    color: var(--muted);
    font-size: 12px;
  }
  .subject {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    color: var(--ink);
    font-size: 13px;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .tag {
    flex: none;
    padding: 0 6px;
    border: 1px solid var(--hairline-strong);
    border-radius: var(--r-xs);
    color: var(--body);
    font-size: 11px;
  }
  .message {
    display: grid;
    gap: 6px;
    margin: 8px 0 4px 60px;
  }
  .message textarea {
    font-family: var(--mono);
    font-size: 13px;
  }
  .row-error {
    margin: 6px 0 0 60px;
  }
  .footer {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
  }
  .summary {
    color: var(--body);
    font-variant-numeric: tabular-nums;
  }
  @media (max-width: 899px) {
    .arrow,
    .action {
      min-width: 44px;
      height: 44px;
    }
    .grip,
    .sha {
      display: none;
    }
    .line {
      flex-wrap: wrap;
    }
    .subject {
      flex-basis: 100%;
      white-space: normal;
    }
    .message,
    .row-error {
      margin-left: 0;
    }
    .row.meld {
      margin-left: 12px;
    }
  }
</style>
