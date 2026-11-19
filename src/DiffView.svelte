<script>
  import { classify } from './lib/diff.js';

  let { title, sub, text, truncated, loading, error } = $props();

  const parsed = $derived(classify(text));
</script>

<div class="diff" aria-busy={loading}>
  <header>
    <p class="title" title={title}>{title || 'No selection'}</p>
    {#if sub}<span class="badge">{sub}</span>{/if}
  </header>
  <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
  <div class="scroll" role="region" aria-label="Diff" tabindex="0">
    {#if error}
      <p class="note error" role="alert">{error}</p>
    {:else if !title}
      <p class="note">Select a file, branch, commit or stash to see its changes.</p>
    {:else if text === '' && !loading}
      <p class="note">No textual changes to show.</p>
    {:else}
      <div class="rows" class:stale={loading}>
        {#each parsed.rows as row}
          <div class="row {row.kind}"><span class="mark" aria-hidden="true">{row.kind === 'add' ? '+' : row.kind === 'del' ? '−' : ''}</span><span class="code">{row.kind === 'add' || row.kind === 'del' ? row.text.slice(1) : row.text}</span></div>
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
  .note {
    padding: 16px;
    color: var(--muted);
  }
  .note.error {
    color: var(--error-text);
  }
</style>
