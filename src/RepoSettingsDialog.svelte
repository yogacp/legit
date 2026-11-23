<script>
  import { onMount, untrack } from 'svelte';
  import Dialog from './Dialog.svelte';
  import GitFlowTab from './GitFlowTab.svelte';
  import LfsTab from './LfsTab.svelte';
  import SubmodulesTab from './SubmodulesTab.svelte';
  import SubtreesTab from './SubtreesTab.svelte';
  import { errorText } from './lib/api.js';

  let { repo, repoApi, openInfo, initialTab = 'template', onclose, ontemplate, onremotes, onunauthorized } = $props();

  const TABS = [
    ['template', 'Commit template'],
    ['remotes', 'Remotes'],
    ['submodules', 'Submodules'],
    ['subtrees', 'Subtrees'],
    ['lfs', 'Git LFS'],
    ['gitflow', 'Git flow'],
  ];
  const MODES = [
    ['none', 'None'],
    ['default', 'Default (Settings › Commit template)'],
    ['custom', 'Custom (this repository only)'],
  ];

  let tab = $state(untrack(() => initialTab));
  let loaded = $state(false);
  let error = $state('');
  let busy = $state(false);

  let mode = $state('default');
  let custom = $state('');
  let shared = $state('');
  let remotes = $state([]);
  let editing = $state(null);
  let editUrl = $state('');
  let newName = $state('');
  let newUrl = $state('');
  let removing = $state(null);

  const effective = $derived(mode === 'none' ? '' : mode === 'custom' ? custom : shared);

  function fail(err) {
    if (err.status === 401) onunauthorized?.();
    error = errorText(err);
  }

  async function load() {
    try {
      const [settings, config] = await Promise.all([repoApi.repoSettings(), repoApi.remoteConfig()]);
      ({ mode, custom, shared } = settings.commitTemplate);
      remotes = config.remotes;
      error = '';
    } catch (err) {
      fail(err);
    } finally {
      loaded = true;
    }
  }

  async function guarded(work) {
    if (busy) return false;
    busy = true;
    error = '';
    try {
      await work();
      return true;
    } catch (err) {
      fail(err);
      return false;
    } finally {
      busy = false;
    }
  }

  async function saveTemplate(event) {
    event.preventDefault();
    if (await guarded(() => repoApi.setCommitTemplate(mode, mode === 'custom' ? custom : undefined))) {
      ontemplate?.(effective);
      onclose();
    }
  }

  async function changeRemotes(work) {
    if (await guarded(work)) {
      await load();
      onremotes?.();
    }
  }

  function startEdit(remote) {
    editing = remote.name;
    editUrl = remote.hasCredentials ? '' : remote.url;
    error = '';
  }

  const submitEdit = (event) => (event.preventDefault(), changeRemotes(async () => {
    await repoApi.setRemoteUrl(editing, editUrl.trim());
    editing = null;
  }));

  const submitAdd = (event) => (event.preventDefault(), changeRemotes(async () => {
    await repoApi.addRemote(newName.trim(), newUrl.trim());
    newName = '';
    newUrl = '';
  }));

  const confirmRemove = () => changeRemotes(async () => {
    await repoApi.removeRemote(removing);
    removing = null;
  });

  function onTabKey(event) {
    const index = TABS.findIndex(([id]) => id === tab);
    const next = event.key === 'ArrowRight' ? index + 1 : event.key === 'ArrowLeft' ? index - 1 : null;
    if (next === null) return;
    event.preventDefault();
    tab = TABS[(next + TABS.length) % TABS.length][0];
    document.getElementById(`repo-settings-tab-${tab}`)?.focus();
  }

  onMount(load);
</script>

<Dialog title="Settings for {repo === '.' ? 'this repository' : repo}" {onclose} wide>
  <div class="tabs" role="tablist" aria-label="Repository settings">
    {#each TABS as [id, label] (id)}
      <button
        type="button"
        role="tab"
        id="repo-settings-tab-{id}"
        class="tab"
        aria-selected={tab === id}
        aria-controls="repo-settings-panel-{id}"
        tabindex={tab === id ? 0 : -1}
        onclick={() => (tab = id)}
        onkeydown={onTabKey}>{label}</button
      >
    {/each}
  </div>

  {#if !loaded}
    <p class="state">Loading…</p>
  {:else if tab === 'template'}
    <div id="repo-settings-panel-template" role="tabpanel" aria-labelledby="repo-settings-tab-template">
    <form onsubmit={saveTemplate}>
      <p class="help">This text fills the commit message box when it is empty, for this repository.</p>
      <fieldset class="modes">
        <legend class="sr-only">Template</legend>
        {#each MODES as [value, label] (value)}
          <label class="mode"><input type="radio" name="template-mode" {value} bind:group={mode} />{label}</label>
        {/each}
      </fieldset>
      {#if mode === 'custom'}
        <label class="field-label" for="template-custom">Template for this repository</label>
        <textarea id="template-custom" class="field mono" rows="8" maxlength="20000" bind:value={custom} spellcheck="false"></textarea>
        <p class="field-help">Lines are committed as written, including lines that start with #.</p>
      {:else if mode === 'default'}
        <p class="preview-label">Default template</p>
        <pre class="preview">{shared === '' ? 'Empty. Write one in Settings › Commit template.' : shared}</pre>
      {/if}
      {#if error}<p class="field-error" role="alert">{error}</p>{/if}
      <div class="dialog-actions">
        <button class="btn" type="button" onclick={onclose}>Cancel</button>
        <button class="btn primary" type="submit" disabled={busy}>Save</button>
      </div>
    </form>
    </div>
  {:else if tab === 'submodules'}
    <SubmodulesTab {repoApi} onchanged={onremotes} />
    <div class="dialog-actions foot"><button class="btn" type="button" onclick={onclose}>Close</button></div>
  {:else if tab === 'gitflow'}
    <GitFlowTab {repoApi} onchanged={onremotes} />
    <div class="dialog-actions foot"><button class="btn" type="button" onclick={onclose}>Close</button></div>
  {:else if tab === 'lfs'}
    <LfsTab {repoApi} onchanged={onremotes} />
    <div class="dialog-actions foot"><button class="btn" type="button" onclick={onclose}>Close</button></div>
  {:else if tab === 'subtrees'}
    <SubtreesTab {repoApi} onchanged={onremotes} />
    <div class="dialog-actions foot"><button class="btn" type="button" onclick={onclose}>Close</button></div>
  {:else}
    <div id="repo-settings-panel-remotes" role="tabpanel" aria-labelledby="repo-settings-tab-remotes">
      {#if remotes.length === 0}
        <p class="state">No remotes yet. Add one below.</p>
      {:else}
        <ul class="remotes">
          {#each remotes as remote (remote.name)}
            <li>
              <div class="remote-row">
                <code class="remote-name">{remote.name}</code>
                <span class="remote-url" title={remote.url}>{remote.url}</span>
                <span class="remote-actions">
                  <button class="btn small" type="button" disabled={busy} onclick={() => startEdit(remote)} aria-label="Edit {remote.name}">Edit</button>
                  <button class="btn small" type="button" disabled={busy} onclick={() => (removing = remote.name)} aria-label="Remove {remote.name}">Remove</button>
                </span>
              </div>
              {#if remote.pushUrl}<p class="field-help">Pushes to {remote.pushUrl}</p>{/if}
              {#if remote.hasCredentials}<p class="field-help">This address contains a login that is hidden here. Edit it to remove the login; git uses your credential manager instead.</p>{/if}
              {#if editing === remote.name}
                <form class="inline-form" onsubmit={submitEdit}>
                  <label class="field-label" for="edit-url">New address for {remote.name}</label>
                  <input id="edit-url" class="field" type="text" bind:value={editUrl} autocomplete="off" autocapitalize="off" spellcheck="false" />
                  <div class="dialog-actions">
                    <button class="btn" type="button" onclick={() => (editing = null)}>Cancel</button>
                    <button class="btn primary" type="submit" disabled={busy || editUrl.trim() === ''}>Save address</button>
                  </div>
                </form>
              {/if}
              {#if removing === remote.name}
                <div class="inline-form" role="group" aria-label="Confirm removing {remote.name}">
                  <p class="dialog-text">Remove <code>{remote.name}</code>? Its remote-tracking branches are removed too. The repository on the server is not touched.</p>
                  <div class="dialog-actions">
                    <button class="btn" type="button" onclick={() => (removing = null)}>Cancel</button>
                    <button class="btn danger" type="button" disabled={busy} onclick={confirmRemove}>Remove remote</button>
                  </div>
                </div>
              {/if}
            </li>
          {/each}
        </ul>
      {/if}

      <form class="add" onsubmit={submitAdd}>
        <h3 class="add-title">Add a remote</h3>
        <div class="add-grid">
          <div>
            <label class="field-label" for="remote-name">Name</label>
            <input id="remote-name" class="field" type="text" bind:value={newName} placeholder="origin" maxlength="64" autocomplete="off" autocapitalize="off" spellcheck="false" />
          </div>
          <div>
            <label class="field-label" for="remote-url">Address</label>
            <input id="remote-url" class="field" type="text" bind:value={newUrl} placeholder="https://git.example.com/team/app.git" autocomplete="off" autocapitalize="off" spellcheck="false" />
          </div>
        </div>
        <p class="field-help">https:// or git@host:owner/repo.git. A login or token in the address is refused.</p>
        <button class="btn" type="submit" disabled={busy || newName.trim() === '' || newUrl.trim() === ''}>Add remote</button>
      </form>

      {#if error}<p class="field-error" role="alert">{error}</p>{/if}
      <div class="dialog-actions foot">
        {#if openInfo?.enabled}
          <button class="btn" type="button" onclick={() => repoApi.openTarget('config').catch(fail)}>Edit config file…</button>
        {/if}
        <button class="btn" type="button" onclick={onclose}>Close</button>
      </div>
    </div>
  {/if}
</Dialog>

<style>
  .tabs {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
    margin-bottom: 16px;
    border-bottom: 1px solid var(--hairline);
  }
  .tab {
    min-height: 36px;
    margin-bottom: -1px;
    padding: 0 14px;
    border: 0;
    border-bottom: 2px solid transparent;
    background: transparent;
    color: var(--body);
    font: 500 14px var(--sans);
    cursor: pointer;
  }
  .tab[aria-selected='true'] {
    border-bottom-color: var(--ink);
    color: var(--ink);
  }
  .state {
    margin: 0 0 16px;
    color: var(--muted);
  }
  .help {
    margin: 0 0 12px;
    color: var(--muted);
    font-size: 13px;
  }
  .modes {
    display: grid;
    gap: 4px;
    margin: 0 0 16px;
    padding: 0;
    border: 0;
  }
  .mode {
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 32px;
    color: var(--ink);
    cursor: pointer;
  }
  .mode input,
  .modes input {
    accent-color: var(--primary);
  }
  .mono {
    font-family: var(--mono);
    font-size: 13px;
    font-variant-ligatures: none;
  }
  textarea.field {
    margin: 6px 0 4px;
  }
  .preview-label {
    margin: 0 0 4px;
    color: var(--muted);
    font-size: 12px;
    font-weight: 600;
  }
  .preview {
    max-height: 160px;
    margin: 0 0 16px;
    padding: 10px 12px;
    overflow: auto;
    border: 1px solid var(--hairline);
    border-radius: var(--r-md);
    background: var(--canvas-soft);
    color: var(--body);
    font: 400 13px var(--mono);
    white-space: pre-wrap;
  }
  .remotes {
    display: grid;
    gap: 12px;
    margin: 0 0 20px;
    padding: 0;
    list-style: none;
  }
  .remote-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px 12px;
  }
  .remote-name {
    color: var(--ink);
    font-size: 13px;
    font-weight: 500;
  }
  .remote-url {
    flex: 1;
    min-width: 0;
    overflow-wrap: anywhere;
    color: var(--body);
    font: 400 13px var(--mono);
  }
  .remote-actions {
    display: inline-flex;
    gap: 6px;
  }
  .btn.small {
    height: 30px;
    padding: 0 12px;
    font-size: 13px;
  }
  .inline-form {
    margin-top: 10px;
    padding: 12px;
    border: 1px solid var(--hairline);
    border-radius: var(--r-md);
    background: var(--canvas-soft);
  }
  .inline-form .field {
    margin: 6px 0 12px;
  }
  .inline-form .dialog-text {
    margin-bottom: 12px;
  }
  .add {
    padding-top: 16px;
    border-top: 1px solid var(--hairline);
  }
  .add-title {
    margin: 0 0 8px;
    color: var(--ink);
    font-size: 14px;
    font-weight: 600;
  }
  .add-grid {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 2fr);
    gap: 12px;
  }
  .add .field {
    margin: 6px 0 0;
  }
  .add .field-help {
    margin: 6px 0 12px;
  }
  .field-error {
    margin: 12px 0 0;
  }
  .dialog-actions {
    margin-top: 16px;
  }
  .dialog-actions.foot {
    margin-top: 20px;
  }
  @media (max-width: 599px) {
    .add-grid {
      grid-template-columns: minmax(0, 1fr);
    }
  }
</style>
