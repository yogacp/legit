<script>
  import { onMount } from 'svelte';
  import { errorText } from './lib/api.js';
  import AccountRetry from './AccountRetry.svelte';
  import { waitForJob } from './lib/job.js';

  let { repoApi, onchanged } = $props();

  let available = $state(true);
  let subtrees = $state([]);
  let loading = $state(true);
  let busy = $state('');
  let error = $state('');
  let note = $state('');
  let prefix = $state('');
  let url = $state('');
  let ref = $state('main');
  let squash = $state(true);
  // A folder whose address was not remembered asks for it before pulling or pushing
  let asking = $state(null);
  let askUrl = $state('');
  let askRef = $state('main');
  // The request of the last job and how it ended, so a failure on authentication can be repeated with the connected account
  let last = null;
  let failed = $state(null);
  let failedWrite = $state(false);

  async function load() {
    try {
      ({ available, subtrees } = await repoApi.subtrees());
    } catch (err) {
      error = errorText(err);
    } finally {
      loading = false;
    }
  }

  // start(extra) sends the request; extra is added to its body
  async function runJob(label, start, { write = false, ...extra } = {}) {
    busy = label;
    error = '';
    note = '';
    failed = null;
    last = { label, start, write };
    try {
      await start(extra);
      const job = await waitForJob(repoApi);
      if (job.status === 'done') note = 'Done.';
      else {
        error = job.error ?? `The job ${job.status}`;
        failed = job;
        failedWrite = write;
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
      runJob('Adding the subtree…', async (extra) => {
        await repoApi.subtreeAction('add', { ...body, ...extra });
        prefix = url = '';
      }))({ prefix: prefix.trim(), url: url.trim(), ref: ref.trim(), squash }));

  function act(action, tree) {
    if (!tree.url || !tree.ref) {
      asking = { action, prefix: tree.prefix };
      askUrl = tree.url;
      askRef = tree.ref || 'main';
      return;
    }
    const body = { prefix: tree.prefix, url: tree.url, ref: tree.ref, squash };
    runJob(action === 'pull' ? 'Pulling…' : 'Pushing…', (extra) => repoApi.subtreeAction(action, { ...body, ...extra }), { write: action === 'push' });
  }

  function submitAsk(event) {
    event.preventDefault();
    const { action, prefix: target } = asking;
    asking = null;
    const body = { prefix: target, url: askUrl.trim(), ref: askRef.trim(), squash };
    runJob(action === 'pull' ? 'Pulling…' : 'Pushing…', (extra) => repoApi.subtreeAction(action, { ...body, ...extra }), { write: action === 'push' });
  }

  onMount(load);
</script>

<div id="repo-settings-panel-subtrees" role="tabpanel" aria-labelledby="repo-settings-tab-subtrees">
  {#if loading}
    <p class="state">Loading…</p>
  {:else if !available}
    <p class="state">This git has no <code>git subtree</code> command. It is part of git's contrib tools: install a git that includes it.</p>
  {:else}
    {#if subtrees.length === 0}
      <p class="state">No subtrees. A subtree copies another repository into a folder of this one and keeps it in sync, without a submodule.</p>
    {:else}
      <ul class="list">
        {#each subtrees as tree (tree.prefix)}
          <li>
            <div class="row">
              <code class="name">{tree.prefix}</code>
              <span class="actions">
                <button class="btn small" type="button" disabled={Boolean(busy)} onclick={() => act('pull', tree)} aria-label="Pull {tree.prefix}">Pull</button>
                <button class="btn small" type="button" disabled={Boolean(busy)} onclick={() => act('push', tree)} aria-label="Push {tree.prefix}">Push</button>
              </span>
            </div>
            <p class="meta">{tree.url ? `${tree.url} · ${tree.ref}` : 'The address is not known yet; it is asked for once.'}</p>
            {#if asking?.prefix === tree.prefix}
              <form class="ask" onsubmit={submitAsk}>
                <label class="field-label" for="ask-url">Address of the other repository</label>
                <input id="ask-url" class="field" type="text" bind:value={askUrl} autocomplete="off" autocapitalize="off" spellcheck="false" />
                <label class="field-label" for="ask-ref">Branch or tag</label>
                <input id="ask-ref" class="field narrow" type="text" bind:value={askRef} autocomplete="off" autocapitalize="off" spellcheck="false" />
                <div class="actions end">
                  <button class="btn small" type="button" onclick={() => (asking = null)}>Cancel</button>
                  <button class="btn small primary" type="submit" disabled={askUrl.trim() === '' || askRef.trim() === ''}>{asking.action === 'pull' ? 'Pull' : 'Push'}</button>
                </div>
              </form>
            {/if}
          </li>
        {/each}
      </ul>
    {/if}

    <form class="add" onsubmit={add}>
      <h3>Add or link a subtree</h3>
      <div class="grid">
        <div>
          <label class="field-label" for="tree-prefix">Folder</label>
          <input id="tree-prefix" class="field" type="text" bind:value={prefix} placeholder="vendor/lib" autocomplete="off" autocapitalize="off" spellcheck="false" />
        </div>
        <div>
          <label class="field-label" for="tree-url">Address</label>
          <input id="tree-url" class="field" type="text" bind:value={url} placeholder="https://git.example.com/team/lib.git" autocomplete="off" autocapitalize="off" spellcheck="false" />
        </div>
      </div>
      <label class="field-label" for="tree-ref">Branch or tag</label>
      <input id="tree-ref" class="field narrow" type="text" bind:value={ref} autocomplete="off" autocapitalize="off" spellcheck="false" />
      <label class="check"><input type="checkbox" bind:checked={squash} /> Squash the other repository's history into one commit</label>
      <p class="help">Needs a clean working copy. The folder is added as a commit. Pull and push use the same squash choice.</p>
      <button class="btn" type="submit" disabled={Boolean(busy) || prefix.trim() === '' || url.trim() === '' || ref.trim() === ''} aria-busy={Boolean(busy)}>Add subtree</button>
    </form>
  {/if}
  {#if busy}<p class="state" role="status">{busy}</p>{/if}
  {#if note}<p class="ok" role="status">{note}</p>{/if}
  {#if error}<p class="field-error" role="alert">{error}</p>{/if}
  <AccountRetry job={failed} write={failedWrite} busy={Boolean(busy)} onretry={() => runJob(last.label, last.start, { useAccount: true, write: last.write })} />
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
    justify-content: space-between;
    gap: 6px 12px;
  }
  .name {
    color: var(--ink);
    font-size: 13px;
    font-weight: 500;
  }
  .actions {
    display: inline-flex;
    gap: 6px;
  }
  .actions.end {
    justify-content: flex-end;
    margin-top: 10px;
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
  .ask {
    margin-top: 8px;
    padding: 12px;
    border: 1px solid var(--hairline);
    border-radius: var(--r-md);
    background: var(--canvas-soft);
  }
  .ask .field {
    margin: 6px 0 8px;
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
    grid-template-columns: minmax(0, 1fr) minmax(0, 2fr);
    gap: 12px;
  }
  .field {
    margin-top: 6px;
  }
  .narrow {
    max-width: 240px;
  }
  .check {
    display: flex;
    gap: 8px;
    align-items: center;
    margin-top: 10px;
    color: var(--ink);
    font-size: 13px;
  }
  .check input {
    accent-color: var(--primary);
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
