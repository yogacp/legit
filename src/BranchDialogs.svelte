<script>
  import { onMount, untrack } from 'svelte';
  import Dialog from './Dialog.svelte';
  import DiffView from './DiffView.svelte';
  import { errorText } from './lib/api.js';

  // dialog: { kind: 'rename' | 'delete' | 'upstream' | 'diff', branch: { name, upstream?, remote? }, current }
  let { dialog, repoApi, remoteBranches, onclose, ondone } = $props();

  const PROTECTED = new Set(['main', 'master']);

  // The dialog is created per use, so its starting values are read once
  const start = untrack(() => dialog);
  let name = $state(start.branch.name);
  let upstream = $state(start.branch.upstream ?? '');
  let confirmName = $state('');
  let forcing = $state(false);
  let error = $state('');
  let busy = $state(false);
  let diff = $state({ text: '', truncated: false, loading: start.kind === 'diff', error: '' });
  let field = $state();

  const branchName = start.branch.name;
  const needsName = $derived(forcing || PROTECTED.has(branchName));
  const upstreamOptions = $derived(remoteBranches.map((b) => b.name));

  async function submit(event) {
    event.preventDefault();
    if (busy) return;
    busy = true;
    error = '';
    try {
      if (dialog.kind === 'rename') {
        await repoApi.renameBranch(branchName, name.trim());
        ondone(`Renamed ${branchName} to ${name.trim()}`);
      } else if (dialog.kind === 'upstream') {
        await repoApi.setUpstream(branchName, upstream === '' ? null : upstream);
        ondone(upstream === '' ? `${branchName} no longer tracks a remote branch` : `${branchName} now tracks ${upstream}`);
      } else {
        await repoApi.deleteBranch(branchName, { force: forcing, confirmName: needsName ? confirmName : undefined });
        ondone(`Deleted ${branchName}`);
      }
    } catch (err) {
      if (dialog.kind === 'delete' && err.details?.code === 'unmerged') {
        forcing = true;
        confirmName = '';
      } else {
        error = errorText(err);
      }
    } finally {
      busy = false;
    }
  }

  onMount(async () => {
    field?.focus();
    if (start.kind !== 'diff') return;
    try {
      diff = { ...(await repoApi.branchDiff(branchName)), loading: false, error: '' };
    } catch (err) {
      diff = { text: '', truncated: false, loading: false, error: errorText(err) };
    }
  });
</script>

{#if dialog.kind === 'diff'}
  <Dialog title="{branchName} against {dialog.current ?? 'the current commit'}" {onclose} xl>
    <p class="help">What checking out <code>{branchName}</code> would change compared with the current commit.</p>
    <div class="diff-box">
      <DiffView title={branchName} sub="diff" text={diff.text} truncated={diff.truncated} loading={diff.loading} error={diff.error} empty="No differences." />
    </div>
    <div class="dialog-actions"><button class="btn" type="button" onclick={onclose}>Close</button></div>
  </Dialog>
{:else if dialog.kind === 'rename'}
  <Dialog title="Rename {branchName}" {onclose}>
    <form onsubmit={submit} novalidate>
      <label class="field-label" for="branch-new-name">New name</label>
      <input id="branch-new-name" class="field" type="text" bind:this={field} bind:value={name} maxlength="200" autocomplete="off" autocapitalize="off" spellcheck="false" />
      {#if error}<p class="field-error" role="alert">{error}</p>{/if}
      <div class="dialog-actions">
        <button class="btn" type="button" onclick={onclose}>Cancel</button>
        <button class="btn primary" type="submit" disabled={busy || name.trim() === '' || name.trim() === branchName}>Rename</button>
      </div>
    </form>
  </Dialog>
{:else if dialog.kind === 'upstream'}
  <Dialog title="Track a remote branch for {branchName}" {onclose}>
    <form onsubmit={submit} novalidate>
      <label class="field-label" for="branch-upstream">Remote branch</label>
      <select id="branch-upstream" class="field" bind:this={field} bind:value={upstream}>
        <option value="">None (stop tracking)</option>
        {#each upstreamOptions as option (option)}<option value={option}>{option}</option>{/each}
      </select>
      <p class="field-help">Pull and push use this branch from now on. Fetch first if the one you want is not listed.</p>
      {#if error}<p class="field-error" role="alert">{error}</p>{/if}
      <div class="dialog-actions">
        <button class="btn" type="button" onclick={onclose}>Cancel</button>
        <button class="btn primary" type="submit" disabled={busy}>Save</button>
      </div>
    </form>
  </Dialog>
{:else}
  <Dialog title={forcing ? `Delete ${branchName} and its unmerged commits?` : `Delete ${branchName}?`} {onclose}>
    <form onsubmit={submit} novalidate>
      {#if forcing}
        <p class="dialog-text">Some commits on <code>{branchName}</code> are not merged anywhere else. Deleting the branch leaves them reachable only through the reflog.</p>
      {:else}
        <p class="dialog-text">The branch <code>{branchName}</code> is deleted. Its commits stay if another branch contains them.</p>
      {/if}
      {#if needsName}
        <label class="field-label" for="branch-confirm">Type <code>{branchName}</code> to confirm</label>
        <input id="branch-confirm" class="field" type="text" bind:this={field} bind:value={confirmName} autocomplete="off" autocapitalize="off" spellcheck="false" />
      {/if}
      {#if error}<p class="field-error" role="alert">{error}</p>{/if}
      <div class="dialog-actions">
        <button class="btn" type="button" onclick={onclose}>Cancel</button>
        <button class="btn danger" type="submit" disabled={busy || (needsName && confirmName !== branchName)}>{forcing ? 'Delete anyway' : 'Delete branch'}</button>
      </div>
    </form>
  </Dialog>
{/if}

<style>
  .help,
  .field-help {
    margin: 0 0 12px;
    color: var(--muted);
    font-size: 13px;
  }
  .field-help {
    margin: 6px 0 12px;
  }
  .field {
    margin: 6px 0 4px;
  }
  .diff-box {
    height: min(60dvh, 520px);
    margin-bottom: 16px;
    overflow: hidden;
    border: 1px solid var(--hairline);
    border-radius: var(--r-md);
  }
  code {
    color: var(--ink);
    font-size: 12px;
  }
  .field-error {
    margin: 8px 0 0;
  }
  .dialog-actions {
    margin-top: 16px;
  }
</style>
