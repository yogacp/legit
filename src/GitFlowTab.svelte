<script>
  import { onMount } from 'svelte';
  import { errorText } from './lib/api.js';

  let { repoApi, onchanged } = $props();

  const TYPES = [
    ['feature', 'Feature', 'A new piece of work, started from develop and merged back into it.'],
    ['release', 'Release', 'Prepares a version: merged into the production branch, tagged, and merged back into develop.'],
    ['hotfix', 'Hotfix', 'A fix for what is released: started from the production branch, merged into it and develop, and tagged.'],
  ];

  let flow = $state(null);
  let loading = $state(true);
  let busy = $state(false);
  let error = $state('');
  let note = $state('');
  let conflict = $state(false);

  let main = $state('main');
  let develop = $state('develop');
  let prefixes = $state({ feature: 'feature/', release: 'release/', hotfix: 'hotfix/' });
  let versiontag = $state('');
  let names = $state({ feature: '', release: '', hotfix: '' });
  let finishing = $state(null);
  let message = $state('');
  let keep = $state(false);

  async function load() {
    try {
      flow = await repoApi.gitflow();
      if (!flow.initialized) main = flow.branches.includes('main') ? 'main' : flow.branches.includes('master') ? 'master' : (flow.branches[0] ?? 'main');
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
    conflict = false;
    try {
      const result = await work();
      note = typeof success === 'function' ? success(result) : success;
    } catch (err) {
      error = errorText(err);
      conflict = err.details?.code === 'conflict';
    } finally {
      busy = false;
      await load();
      onchanged?.();
    }
  }

  const init = (event) => (event.preventDefault(), change(() => repoApi.gitflowInit({ main, develop, ...prefixes, versiontag }), 'Git flow is set up.'));

  const start = (event, type) =>
    (event.preventDefault(),
    change(async () => {
      const result = await repoApi.gitflowStart(type, names[type].trim());
      names[type] = '';
      return result;
    }, (result) => `Started ${result.branch} and switched to it.`));

  function askFinish(type, name) {
    finishing = { type, name };
    message = '';
    keep = false;
    error = '';
  }

  async function finish(event) {
    event.preventDefault();
    const { type, name } = finishing;
    finishing = null;
    await change(
      () => repoApi.gitflowFinish({ type, name, keep, ...(type === 'feature' ? {} : { message }) }),
      (result) => `Finished ${type} ${name}${result.tag ? `, tagged ${result.tag}` : ''}. You are on ${result.branch}.`,
    );
  }

  onMount(load);
</script>

<div id="repo-settings-panel-gitflow" role="tabpanel" aria-labelledby="repo-settings-tab-gitflow">
  {#if loading}
    <p class="state">Loading…</p>
  {:else if !flow?.initialized}
    <form onsubmit={init}>
      <p class="state">Git flow is a branching model: a production branch, a development branch, and short-lived feature, release and hotfix branches with fixed rules for starting and finishing them.</p>
      <div class="grid">
        <div>
          <label class="field-label" for="flow-main">Production branch</label>
          <select id="flow-main" class="field" bind:value={main}>
            {#each flow?.branches ?? [] as branch (branch)}<option value={branch}>{branch}</option>{/each}
          </select>
        </div>
        <div>
          <label class="field-label" for="flow-develop">Development branch</label>
          <input id="flow-develop" class="field" type="text" bind:value={develop} autocomplete="off" autocapitalize="off" spellcheck="false" />
        </div>
      </div>
      <div class="grid four">
        {#each TYPES as [type, label] (type)}
          <div>
            <label class="field-label" for="flow-prefix-{type}">{label} prefix</label>
            <input id="flow-prefix-{type}" class="field" type="text" bind:value={prefixes[type]} autocomplete="off" autocapitalize="off" spellcheck="false" />
          </div>
        {/each}
        <div>
          <label class="field-label" for="flow-tag">Version tag prefix</label>
          <input id="flow-tag" class="field" type="text" bind:value={versiontag} placeholder="v" autocomplete="off" autocapitalize="off" spellcheck="false" />
        </div>
      </div>
      <p class="help">The development branch is created from the production branch if it does not exist. The settings are kept in the repository's git config, as git-flow (AVH) does, so that tool can carry on from here.</p>
      <button class="btn primary" type="submit" disabled={busy || develop.trim() === ''}>Set up git flow</button>
    </form>
  {:else}
    <p class="state">
      Production <code>{flow.main}</code> · development <code>{flow.develop}</code>{#if flow.current} · you are on {flow.current.type} <code>{flow.current.name}</code>{/if}
    </p>
    {#each TYPES as [type, label, help] (type)}
      <section class="type" aria-labelledby="flow-title-{type}">
        <h3 id="flow-title-{type}">{label}</h3>
        <p class="help">{help}</p>
        {#if flow.open[type].length > 0}
          <ul class="open">
            {#each flow.open[type] as name (name)}
              <li>
                <code>{flow.prefixes[type]}{name}</code>
                <button class="btn small" type="button" disabled={busy} onclick={() => askFinish(type, name)} aria-label="Finish {type} {name}">Finish…</button>
              </li>
              {#if finishing?.type === type && finishing.name === name}
                <li class="confirm">
                  <form onsubmit={finish}>
                    {#if type !== 'feature'}
                      <label class="field-label" for="flow-message">Tag message</label>
                      <input id="flow-message" class="field" type="text" bind:value={message} placeholder="{label} {name}" maxlength="200" autocomplete="off" />
                    {/if}
                    <label class="check"><input type="checkbox" bind:checked={keep} /> Keep the branch afterwards</label>
                    <div class="actions">
                      <button class="btn small" type="button" onclick={() => (finishing = null)}>Cancel</button>
                      <button class="btn small primary" type="submit">Finish {type}</button>
                    </div>
                  </form>
                </li>
              {/if}
            {/each}
          </ul>
        {/if}
        <form class="start" onsubmit={(e) => start(e, type)}>
          <label class="sr-only" for="flow-name-{type}">Name of the new {type}</label>
          <input id="flow-name-{type}" class="field" type="text" bind:value={names[type]} placeholder={type === 'feature' ? 'login-page' : '1.2.0'} autocomplete="off" autocapitalize="off" spellcheck="false" />
          <button class="btn" type="submit" disabled={busy || names[type].trim() === ''}>Start {type}</button>
        </form>
      </section>
    {/each}
  {/if}
  {#if note}<p class="ok" role="status">{note}</p>{/if}
  {#if error}
    <p class="field-error" role="alert">{error}</p>
    {#if conflict}<p class="help">The conflict banner at the top of the repository lists the files; resolve them, continue the merge, then finish again.</p>{/if}
  {/if}
</div>

<style>
  .state {
    margin: 0 0 12px;
    color: var(--muted);
  }
  .help {
    margin: 0 0 8px;
    color: var(--muted);
    font-size: 12px;
  }
  .ok {
    margin: 12px 0 0;
    color: var(--success-text);
    font-size: 13px;
  }
  .grid {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
    gap: 12px;
    margin-bottom: 12px;
  }
  .grid.four {
    grid-template-columns: repeat(4, minmax(0, 1fr));
  }
  .field {
    margin-top: 6px;
  }
  .type {
    padding: 12px 0;
    border-top: 1px solid var(--hairline);
  }
  h3 {
    margin: 0 0 2px;
    color: var(--ink);
    font-size: 14px;
    font-weight: 600;
  }
  .open {
    display: grid;
    gap: 6px;
    margin: 0 0 8px;
    padding: 0;
    list-style: none;
  }
  .open li {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  .open li.confirm {
    display: block;
    padding: 10px 12px;
    border: 1px solid var(--hairline);
    border-radius: var(--r-md);
    background: var(--canvas-soft);
  }
  code {
    color: var(--ink);
    font-size: 12px;
  }
  .start {
    display: flex;
    gap: 8px;
  }
  .start .field {
    flex: 1;
    margin: 0;
  }
  .btn.small {
    height: 30px;
    padding: 0 12px;
    font-size: 13px;
  }
  .check {
    display: flex;
    gap: 8px;
    align-items: center;
    margin-top: 8px;
    color: var(--ink);
    font-size: 13px;
  }
  .check input {
    accent-color: var(--primary);
  }
  .actions {
    display: flex;
    justify-content: flex-end;
    gap: 6px;
    margin-top: 10px;
  }
  .field-error {
    margin: 12px 0 4px;
  }
  @media (max-width: 599px) {
    .grid,
    .grid.four {
      grid-template-columns: minmax(0, 1fr);
    }
  }
</style>
