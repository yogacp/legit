<script>
  import { onMount } from 'svelte';
  import { errorText } from './lib/api.js';
  import AccountRetry from './AccountRetry.svelte';
  import { waitForJob } from './lib/job.js';

  let { repoApi, onchanged } = $props();

  const STATE_TEXT = { ok: 'up to date', modified: 'a different commit is checked out', new: 'not cloned yet', conflict: 'conflict' };

  let submodules = $state([]);
  let loading = $state(true);
  let busy = $state('');
  let error = $state('');
  let note = $state('');
  let url = $state('');
  let path = $state('');
  let branch = $state('');
  let removing = $state(null);
  // The request of the last job and how it ended, so a failure on authentication can be repeated with the connected account
  let last = null;
  let failed = $state(null);

  async function load() {
    try {
      submodules = (await repoApi.submodules()).submodules;
    } catch (err) {
      error = errorText(err);
    } finally {
      loading = false;
    }
  }

  // Cloning runs in the background; this waits for it and shows how it ended
  // start(extra) sends the request; extra is added to its body
  async function runJob(label, start, extra = {}) {
    busy = label;
    error = '';
    note = '';
    failed = null;
    last = { label, start };
    try {
      await start(extra);
      const job = await waitForJob(repoApi, { onTick: (j) => (busy = j.status === 'running' ? `${label} (${j.progress ?? 'running'})` : label) });
      if (job.status === 'done') note = 'Done.';
      else {
        error = job.error ?? `The job ${job.status}`;
        failed = job;
      }
    } catch (err) {
      error = errorText(err);
    } finally {
      busy = '';
      await load();
      onchanged?.();
    }
  }

  const add = (event) =>
    (event.preventDefault(),
    ((body) =>
      runJob('Adding the submodule…', async (extra) => {
        await repoApi.addSubmodule({ ...body, ...extra });
        url = path = branch = '';
      }))({ url: url.trim(), path: path.trim(), branch: branch.trim() }));

  async function remove() {
    const target = removing;
    removing = null;
    busy = 'Removing…';
    error = '';
    note = '';
    try {
      await repoApi.removeSubmodule(target);
      note = `Removed ${target}. The removal is staged.`;
    } catch (err) {
      error = errorText(err);
    } finally {
      busy = '';
      await load();
      onchanged?.();
    }
  }

  onMount(load);
</script>

<div id="repo-settings-panel-submodules" role="tabpanel" aria-labelledby="repo-settings-tab-submodules">
  {#if loading}
    <p class="state">Loading…</p>
  {:else if submodules.length === 0}
    <p class="state">No submodules. A submodule is another repository kept in a folder of this one, at a fixed commit.</p>
  {:else}
    <ul class="list">
      {#each submodules as sub (sub.path)}
        <li>
          <div class="row">
            <code class="name">{sub.path}</code>
            <span class="status" class:warn={sub.state !== 'ok'}>{STATE_TEXT[sub.state]}</span>
            <span class="actions">
              <button class="btn small" type="button" disabled={Boolean(busy)} onclick={() => runJob('Updating…', (extra) => repoApi.updateSubmodules(sub.path, extra))}>Update</button>
              <button class="btn small" type="button" disabled={Boolean(busy)} onclick={() => (removing = sub.path)} aria-label="Remove {sub.path}">Remove</button>
            </span>
          </div>
          <p class="meta">{sub.url}{#if sub.branch} · branch {sub.branch}{/if} · <code>{sub.hash.slice(0, 7)}</code>{#if sub.describe}{' '}({sub.describe}){/if}</p>
          {#if removing === sub.path}
            <div class="confirm" role="group" aria-label="Confirm removing {sub.path}">
              <p>Remove <code>{sub.path}</code> from this repository? The folder is deleted and the removal is staged; the other repository is not touched.</p>
              <div class="actions">
                <button class="btn small" type="button" onclick={() => (removing = null)}>Cancel</button>
                <button class="btn small danger" type="button" onclick={remove}>Remove submodule</button>
              </div>
            </div>
          {/if}
        </li>
      {/each}
    </ul>
    <button class="btn small" type="button" disabled={Boolean(busy)} onclick={() => runJob('Updating…', (extra) => repoApi.updateSubmodules(undefined, extra))}>Update all</button>
  {/if}

  <form class="add" onsubmit={add}>
    <h3>Add a submodule</h3>
    <div class="grid">
      <div>
        <label class="field-label" for="sub-url">Address</label>
        <input id="sub-url" class="field" type="text" bind:value={url} placeholder="https://git.example.com/team/lib.git" autocomplete="off" autocapitalize="off" spellcheck="false" />
      </div>
      <div>
        <label class="field-label" for="sub-path">Folder</label>
        <input id="sub-path" class="field" type="text" bind:value={path} placeholder="libs/lib" autocomplete="off" autocapitalize="off" spellcheck="false" />
      </div>
    </div>
    <label class="field-label" for="sub-branch">Branch to follow (optional)</label>
    <input id="sub-branch" class="field narrow" type="text" bind:value={branch} placeholder="main" autocomplete="off" autocapitalize="off" spellcheck="false" />
    <p class="help">The folder is cloned from the address; private repositories use the credentials saved in git. The addition is staged for you to commit.</p>
    <button class="btn" type="submit" disabled={Boolean(busy) || url.trim() === '' || path.trim() === ''} aria-busy={Boolean(busy)}>Add submodule</button>
  </form>
  {#if busy}<p class="state" role="status">{busy}</p>{/if}
  {#if note}<p class="ok" role="status">{note}</p>{/if}
  {#if error}<p class="field-error" role="alert">{error}</p>{/if}
  <AccountRetry job={failed} busy={Boolean(busy)} onretry={() => runJob(last.label, last.start, { useAccount: true })} />
</div>

<style>
  .state {
    margin: 0 0 16px;
    color: var(--muted);
  }
  .ok {
    margin: 12px 0 0;
    color: var(--success-text);
    font-size: 13px;
  }
  .list {
    display: grid;
    gap: 12px;
    margin: 0 0 12px;
    padding: 0;
    list-style: none;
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
  .status {
    flex: 1;
    color: var(--muted);
    font-size: 12px;
  }
  .status.warn {
    color: var(--error-text);
  }
  .actions {
    display: inline-flex;
    gap: 6px;
  }
  .meta {
    margin: 2px 0 0;
    color: var(--muted);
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
  .add {
    margin-top: 16px;
    padding-top: 16px;
    border-top: 1px solid var(--hairline);
  }
  h3 {
    margin: 0 0 8px;
    color: var(--ink);
    font-size: 14px;
    font-weight: 600;
  }
  .grid {
    display: grid;
    grid-template-columns: minmax(0, 2fr) minmax(0, 1fr);
    gap: 12px;
  }
  .field {
    margin-top: 6px;
  }
  .narrow {
    max-width: 240px;
  }
  .help {
    margin: 6px 0 12px;
    color: var(--muted);
    font-size: 12px;
  }
  .field-error {
    margin: 12px 0 0;
  }
  @media (max-width: 599px) {
    .grid {
      grid-template-columns: minmax(0, 1fr);
    }
  }
</style>
