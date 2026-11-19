<script>
  import { classify } from './lib/diff.js';

  let {
    title,
    sub,
    text,
    truncated,
    loading,
    error,
    empty = 'Select a file, branch, commit or stash to see its changes.',
    hunks = [],
    hunkActions = [],
    onhunk,
    busy = false,
    actions,
  } = $props();

  const parsed = $derived(classify(text));
  const hunkAt = $derived(new Map(hunks.map((h) => [h.line, h])));
</script>

<div class="diff" aria-busy={loading}>
  <header>
    <p class="title" title={title}>{title || 'No selection'}</p>
    {#if sub}<span class="badge">{sub}</span>{/if}
    {#if actions && title}<div class="head-actions">{@render actions()}</div>{/if}
  </header>
  <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
  <div class="scroll" role="region" aria-label="Diff" tabindex="0">
    {#if error}
      <p class="note error" role="alert">{error}</p>
    {:else if !title}
      <p class="note">{empty}</p>
    {:else if text === '' && !loading}
      <p class="note">No textual changes to show.</p>
    {:else}
      <div class="rows" class:stale={loading}>
        {#each parsed.rows as row, i}
          {@const hunk = row.kind === 'hunk' ? hunkAt.get(i) : undefined}
          {#if hunk && hunkActions.length > 0}
            <div class="row hunk with-actions">
              <span class="mark" aria-hidden="true"></span><span class="code">{row.text}</span>
              <span class="hunk-actions">
                {#each hunkActions as a (a.action)}
                  <button
                    type="button"
                    class="hunk-btn"
                    class:danger={a.danger}
                    disabled={busy || loading}
                    aria-label="{a.label} {hunk.index + 1} of {hunks.length}"
                    onclick={() => onhunk?.(a.action, hunk)}>{a.label}</button
                  >
                {/each}
              </span>
            </div>
          {:else}
            <div class="row {row.kind}"><span class="mark" aria-hidden="true">{row.kind === 'add' ? '+' : row.kind === 'del' ? '−' : ''}</span><span class="code">{row.kind === 'add' || row.kind === 'del' ? row.text.slice(1) : row.text}</span></div>
          {/if}
        {/each}
      </div>
      {#if parsed.hidden > 0 || truncated}
        <p class="note">Output cut short{parsed.hidden > 0 ? `: ${parsed.hidden} more lines not shown` : ''}. Use git in a terminal for the full diff.</p>
      {/if}
    {/if}
  </div>
</div>

<style>
  .diff {
    display: flex;
    flex-direction: column;
    flex: 1;
    min-height: 0;
  }
  header {
    display: flex;
    align-items: center;
    gap: 12px;
    min-height: 40px;
    padding: 4px 16px;
    border-bottom: 1px solid var(--hairline);
  }
  .title {
    flex: 0 1 auto;
    min-width: 0;
    overflow: hidden;
    color: var(--ink);
    font: 500 13px var(--mono);
    font-variant-ligatures: none;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .badge {
    flex: none;
    padding: 2px 10px;
    border-radius: 9999px;
    background: var(--surface-strong);
    color: var(--ink);
    font-size: 11px;
    font-weight: 600;
    letter-spacing: 0.88px;
    text-transform: uppercase;
  }
  .scroll {
    flex: 1;
    min-height: 0;
    overflow: auto;
    background: var(--canvas-soft);
  }
  .rows {
    min-width: max-content;
    padding: 8px 0;
    font: 400 13px/1.5 var(--mono);
    font-variant-numeric: tabular-nums;
    font-variant-ligatures: none;
    transition: opacity var(--ease);
  }
  .rows.stale {
    opacity: 0.55;
  }
  .row {
    display: flex;
    padding-right: 16px;
    white-space: pre;
    color: var(--body);
  }
  .mark {
    flex: none;
    width: 32px;
    padding-right: 8px;
    text-align: right;
    user-select: none;
  }
  .row.add {
    background: var(--add-bg);
    color: var(--ink);
  }
  .row.add .mark {
    color: var(--success-text);
  }
  .row.del {
    background: var(--del-bg);
    color: var(--ink);
  }
  .row.del .mark {
    color: var(--error-text);
  }
  .row.ctx {
    color: var(--ink);
  }
  .row.hunk {
    margin: 6px 0;
    background: var(--hairline-soft);
    color: var(--muted);
  }
  .row.meta {
    color: var(--muted);
  }
  .row.meta .code {
    padding-left: 8px;
  }
  .row.hunk .code {
    padding-left: 8px;
  }
  .head-actions {
    display: flex;
    gap: 6px;
    margin-left: auto;
  }
  .row.with-actions {
    position: sticky;
    left: 0;
    align-items: center;
  }
  .hunk-actions {
    position: sticky;
    right: 8px;
    display: inline-flex;
    gap: 6px;
    margin-left: auto;
    padding-left: 16px;
    font-family: var(--sans);
  }
  .hunk-btn {
    min-height: 26px;
    padding: 0 10px;
    border: 1px solid var(--control-border);
    border-radius: var(--r-sm);
    background: var(--card);
    color: var(--ink);
    font: 500 12px var(--sans);
    cursor: pointer;
    transition: background-color var(--ease);
  }
  .hunk-btn:hover:not(:disabled) {
    background: var(--hairline-soft);
  }
  .hunk-btn:active:not(:disabled) {
    background: var(--hairline);
  }
  .hunk-btn:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }
  .hunk-btn.danger {
    color: var(--error-text);
  }
  @media (pointer: coarse), (max-width: 899px) {
    .hunk-btn {
      min-height: 44px;
    }
  }
  .note {
    padding: 16px;
    color: var(--muted);
  }
  .note.error {
    color: var(--error-text);
  }
</style>
