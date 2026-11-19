<script>
  let { operation, conflicts, busy, onaction, onresolve } = $props();

  const NAMES = { merge: 'Merge', rebase: 'Rebase', 'cherry-pick': 'Cherry-pick', revert: 'Revert' };
  // During a rebase git swaps the meaning: "ours" is the branch being rebased onto
  const SIDES = $derived(
    operation === 'rebase'
      ? { ours: 'Keep upstream', theirs: 'Keep your commit' }
      : { ours: 'Keep current', theirs: 'Keep incoming' },
  );
</script>

<section class="banner" aria-label="{NAMES[operation]} in progress">
  <div class="head">
    <p class="title">
      <strong>{NAMES[operation]} in progress.</strong>
      {conflicts.length === 0
        ? 'All conflicts are resolved; continue to finish.'
        : `${conflicts.length} file${conflicts.length === 1 ? ' has' : 's have'} conflicts. Edit them, or keep one side, then continue.`}
    </p>
    <div class="actions">
      {#if operation !== 'merge'}
        <button class="btn small" type="button" disabled={busy} onclick={() => onaction('skip')}>Skip commit</button>
      {/if}
      <button class="btn small" type="button" disabled={busy} onclick={() => onaction('abort')}>Abort</button>
      <button class="btn small primary" type="button" disabled={busy || conflicts.length > 0} onclick={() => onaction('continue')}>Continue</button>
    </div>
  </div>
  {#if conflicts.length > 0}
    <ul class="files">
      {#each conflicts as file (file.path)}
        <li>
          <code>{file.path}</code>
          <span class="file-actions">
            <button class="btn small" type="button" disabled={busy} onclick={() => onresolve(file.path, 'ours')}>{SIDES.ours}</button>
            <button class="btn small" type="button" disabled={busy} onclick={() => onresolve(file.path, 'theirs')}>{SIDES.theirs}</button>
          </span>
        </li>
      {/each}
    </ul>
  {/if}
</section>

<style>
  .banner {
    margin: 12px 12px 0;
    padding: 12px 16px;
    border: 1px solid var(--ink);
    border-radius: var(--r-lg);
    background: var(--card);
  }
  .head {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
  }
  .title {
    color: var(--ink);
  }
  .title strong {
    font-weight: 600;
  }
  .actions,
  .file-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .files {
    display: grid;
    gap: 6px;
    margin: 10px 0 0;
    padding: 10px 0 0;
    border-top: 1px solid var(--hairline);
    list-style: none;
  }
  .files li {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  .files code {
    min-width: 0;
    color: var(--ink);
    font-size: 13px;
    overflow-wrap: anywhere;
  }
</style>
