<script>
  import { onMount } from 'svelte';
  import { errorText } from './lib/api.js';

  let { repoApi, onchanged } = $props();

  let info = $state(null);
  let loading = $state(true);
  let busy = $state(false);
  let error = $state('');
  let note = $state('');
  let pattern = $state('');
  let removing = $state(null);

  async function load() {
    try {
      info = await repoApi.lfs();
    } catch (err) {
      error = errorText(err);
    } finally {
      loading = false;
    }
  }

  async function change(work, success) {
    if (busy) return;
    busy = true;
    error = '';
    note = '';
    try {
      await work();
      note = success;
    } catch (err) {
      error = errorText(err);
    } finally {
      busy = false;
      await load();
      onchanged?.();
    }
  }

  const track = (event) => (event.preventDefault(), change(async () => { await repoApi.lfsTrack(pattern.trim()); pattern = ''; }, 'Tracked. The .gitattributes change is not committed yet.'));

  async function untrack() {
    const target = removing;
    removing = null;
    await change(() => repoApi.lfsUntrack(target), `Stopped tracking ${target}. Files already in LFS stay there.`);
  }

  onMount(load);
</script>

<div id="repo-settings-panel-lfs" role="tabpanel" aria-labelledby="repo-settings-tab-lfs">
  {#if loading}
    <p class="state">Loading…</p>
  {:else if !info?.installed}
    <p class="state">Git LFS is not installed on this computer. Large file storage keeps big files outside the repository; install it from <code>git-lfs.com</code> (for example <code>brew install git-lfs</code>), then reopen this tab.</p>
  {:else}
    <div class="status">
      <p>{info.enabled ? 'Git LFS is set up for this repository.' : 'Git LFS is installed but not set up for this repository yet.'}</p>
      {#if !info.enabled}
        <button class="btn small" type="button" disabled={busy} onclick={() => change(() => repoApi.lfsInstall(), 'Git LFS is set up for this repository.')}>Set up here</button>
      {/if}
    </div>

    {#if info.patterns.length === 0}
      <p class="state">No file patterns are tracked yet.</p>
    {:else}
      <ul class="list" aria-label="Tracked patterns">
        {#each info.patterns as item (item.pattern)}
          <li>
            <div class="row">
              <code class="name">{item.pattern}</code>
              <span class="source">{item.source}</span>
              <button class="btn small" type="button" disabled={busy} onclick={() => (removing = item.pattern)} aria-label="Stop tracking {item.pattern}">Untrack</button>
            </div>
            {#if removing === item.pattern}
              <div class="confirm" role="group" aria-label="Confirm untracking {item.pattern}">
                <p>Stop tracking <code>{item.pattern}</code> with LFS? New files matching it are stored normally. Files already in LFS are not moved back.</p>
                <div class="actions">
                  <button class="btn small" type="button" onclick={() => (removing = null)}>Cancel</button>
                  <button class="btn small danger" type="button" onclick={untrack}>Untrack</button>
                </div>
              </div>
            {/if}
          </li>
        {/each}
      </ul>
    {/if}

    <form class="add" onsubmit={track}>
      <label class="field-label" for="lfs-pattern">Track a pattern</label>
      <div class="inline">
        <input id="lfs-pattern" class="field" type="text" bind:value={pattern} placeholder="*.psd or assets/*.bin" autocomplete="off" autocapitalize="off" spellcheck="false" />
        <button class="btn" type="submit" disabled={busy || pattern.trim() === ''}>Track</button>
      </div>
    </form>

    <p class="count">{info.files} {info.files === 1 ? 'file is' : 'files are'} stored in LFS in the current commit.</p>
    {#if info.sample.length > 0}
      <ul class="files" aria-label="Files in LFS">
        {#each info.sample.slice(0, 12) as file (file)}<li><code>{file}</code></li>{/each}
      </ul>
      {#if info.files > 12}<p class="count">and {info.files - 12} more</p>{/if}
    {/if}
  {/if}
  {#if note}<p class="ok" role="status">{note}</p>{/if}
  {#if error}<p class="field-error" role="alert">{error}</p>{/if}
</div>

<style>
  .state {
    margin: 0 0 16px;
    color: var(--muted);
  }
  .status {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 8px 12px;
    margin-bottom: 12px;
  }
  .status p {
    margin: 0;
    color: var(--ink);
  }
  .ok {
    margin: 12px 0 0;
    color: var(--success-text);
    font-size: 13px;
  }
  .list,
  .files {
    display: grid;
    gap: 8px;
    margin: 0 0 12px;
    padding: 0;
    list-style: none;
  }
  .files {
    gap: 2px;
  }
  .row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px 12px;
  }
  .name {
    color: var(--ink);
    font-size: 13px;
    font-weight: 500;
  }
  .source {
    flex: 1;
    color: var(--muted);
    font-size: 12px;
  }
  code {
    font-size: 12px;
    overflow-wrap: anywhere;
  }
  .btn.small {
    height: 30px;
    padding: 0 12px;
    font-size: 13px;
  }
  .confirm {
    margin-top: 8px;
    padding: 12px;
    border: 1px solid var(--hairline);
    border-radius: var(--r-md);
    background: var(--canvas-soft);
    font-size: 13px;
  }
  .confirm p {
    margin: 0 0 8px;
  }
  .actions {
    display: flex;
    justify-content: flex-end;
    gap: 6px;
  }
  .add {
    margin-top: 12px;
    padding-top: 12px;
    border-top: 1px solid var(--hairline);
  }
  .inline {
    display: flex;
    gap: 8px;
    margin-top: 6px;
  }
  .inline .field {
    flex: 1;
  }
  .count {
    margin: 12px 0 4px;
    color: var(--muted);
    font-size: 13px;
  }
  .field-error {
    margin: 12px 0 0;
  }
</style>
