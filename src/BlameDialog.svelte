<script>
  import { onMount } from 'svelte';
  import Dialog from './Dialog.svelte';
  import { errorText } from './lib/api.js';

  // target: { path, hash } (hash empty for the working copy); onopen(hash) shows a commit in History
  let { repoApi, target, onclose, onopen } = $props();

  const UNCOMMITTED = '0'.repeat(40);

  let loading = $state(true);
  let error = $state('');
  let result = $state({ lines: [], commits: {}, total: 0, truncated: false });

  const rows = $derived(
    result.lines.map((line, index) => ({ ...line, number: index + 1, first: index === 0 || result.lines[index - 1].hash !== line.hash })),
  );
  const date = (seconds) => (seconds > 0 ? new Date(seconds * 1000).toLocaleDateString(undefined, { dateStyle: 'medium' }) : '');

  onMount(async () => {
    try {
      result = await repoApi.blame(target.path, target.hash || undefined);
    } catch (err) {
      error = errorText(err);
    } finally {
      loading = false;
    }
  });
</script>

<Dialog title="Blame: {target.path}" {onclose} xl>
  <p class="help">
    {#if target.hash}The file as it was at <code>{target.hash.slice(0, 7)}</code>.{:else}The file in your working copy; lines you changed and did not commit say so.{/if}
    Pick a commit to see it in History.
  </p>
  {#if loading}
    <p class="state">Reading the history of the file…</p>
  {:else if error}
    <p class="state error" role="alert">{error}</p>
  {:else}
    <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
    <div class="scroll" role="region" aria-label="Blame of {target.path}" tabindex="0">
      <table>
        <thead class="sr-only"><tr><th>Commit</th><th>Author</th><th>Date</th><th>Line</th><th>Text</th></tr></thead>
        <tbody>
          {#each rows as row (row.number)}
            {@const commit = result.commits[row.hash]}
            <tr class:first={row.first}>
              <td class="c-hash">
                {#if row.first}
                  {#if row.hash === UNCOMMITTED}
                    <span class="uncommitted">not committed</span>
                  {:else}
                    <button type="button" class="link" title={commit?.summary} onclick={() => onopen(row.hash)}>{row.hash.slice(0, 7)}</button>
                  {/if}
                {:else}<span class="sr-only">same commit</span>{/if}
              </td>
              <td class="c-author">{#if row.first}{row.hash === UNCOMMITTED ? '' : commit?.author}{/if}</td>
              <td class="c-date">{#if row.first}{date(commit?.time)}{/if}</td>
              <td class="c-line">{row.number}</td>
              <td class="c-text"><code>{row.text}</code></td>
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
    {#if result.truncated}<p class="help">Showing the first {result.lines.length} of {result.total} lines.</p>{/if}
  {/if}
  <div class="dialog-actions"><button class="btn" type="button" onclick={onclose}>Close</button></div>
</Dialog>

<style>
  .help {
    margin: 0 0 12px;
    color: var(--muted);
    font-size: 13px;
  }
  .state {
    margin: 0 0 16px;
    color: var(--muted);
  }
  .state.error {
    color: var(--error-text);
  }
  .scroll {
    height: min(62dvh, 560px);
    margin-bottom: 16px;
    overflow: auto;
    border: 1px solid var(--hairline);
    border-radius: var(--r-md);
  }
  table {
    width: 100%;
    border-collapse: collapse;
    font-size: 12px;
  }
  td {
    padding: 0 8px;
    height: 20px;
    vertical-align: top;
    white-space: nowrap;
  }
  tr.first td {
    border-top: 1px solid var(--hairline-soft);
  }
  .c-hash {
    width: 84px;
    font-family: var(--mono);
  }
  .c-author {
    max-width: 140px;
    overflow: hidden;
    color: var(--body);
    text-overflow: ellipsis;
  }
  .c-date {
    width: 100px;
    color: var(--muted);
  }
  .c-line {
    width: 44px;
    color: var(--muted);
    font-family: var(--mono);
    font-variant-numeric: tabular-nums;
    text-align: right;
  }
  .c-text {
    width: 100%;
  }
  code {
    color: var(--ink);
    font: 400 12px var(--mono);
    font-variant-ligatures: none;
    white-space: pre;
  }
  .link {
    padding: 0;
    border: 0;
    background: none;
    color: var(--ink);
    font: inherit;
    text-decoration: underline;
    cursor: pointer;
  }
  .uncommitted {
    color: var(--muted);
    font: 400 11px var(--sans);
  }
  .dialog-actions {
    margin-top: 0;
  }
</style>
