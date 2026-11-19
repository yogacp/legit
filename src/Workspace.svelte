<script>
  import { onDestroy, onMount, tick } from 'svelte';
  import Icon from './Icon.svelte';
  import Panel from './Panel.svelte';
  import { api, errorText } from './lib/api.js';
  import { folderFromUrl, protocolOf, toHttps, toSsh } from './lib/remote.js';

  let { root, protocols = ['https', 'ssh'], onopen, onunauthorized } = $props();

  const EXAMPLES = { https: 'https://git.example.com/team/app.git', ssh: 'git@git.example.com:team/app.git' };

  let repos = $state([]);
  let cursor = $state(0);
  let loaded = $state(false);
  let listError = $state('');

  let url = $state('');
  let preferred = $state('https');
  let folder = $state('');
  let urlError = $state('');
  let folderError = $state('');
  let job = $state({ status: 'idle' });
  let submitting = $state(false);
  let urlField = $state();
  let pollTimer;

  const detected = $derived(protocolOf(url));
  const method = $derived(detected === 'ssh' ? 'ssh' : detected === 'https' || detected === 'http' ? 'https' : preferred);
  const suggested = $derived(folderFromUrl(url));
  const running = $derived(job.status === 'running');
  const items = $derived(repos.map((name) => ({ key: name, name })));

  export async function refresh() {
    try {
      repos = (await api.repos()).repos;
      listError = '';
      cursor = Math.min(cursor, Math.max(repos.length - 1, 0));
    } catch (error) {
      if (error.status === 401) onunauthorized?.();
      else listError = errorText(error);
    } finally {
      loaded = true;
    }
  }

  function chooseMethod(next) {
    preferred = next;
    const converted = next === 'ssh' ? toSsh(url) : toHttps(url);
    if (converted) url = converted;
  }

  async function poll() {
    clearTimeout(pollTimer);
    try {
      job = await api.cloneStatus();
    } catch (error) {
      if (error.status === 401) return onunauthorized?.();
    }
    if (job.status === 'running') {
      pollTimer = setTimeout(poll, 600);
    } else if (job.status === 'done') {
      await refresh();
      const index = repos.indexOf(job.folder);
      if (index >= 0) cursor = index;
    }
  }

  async function clone(event) {
    event.preventDefault();
    urlError = '';
    folderError = '';
    const value = url.trim();
    if (value === '') {
      urlError = 'Enter the repository URL.';
    } else if (!detected) {
      urlError = 'Use an https:// URL or git@host:owner/repo.git.';
    } else if (!protocols.includes(detected)) {
      urlError = `${detected.toUpperCase()} is not allowed here. Allowed: ${protocols.join(', ')}.`;
    }
    if (urlError) {
      urlField?.focus();
      return;
    }
    submitting = true;
    try {
      job = await api.clone(value, folder.trim() || undefined);
      poll();
    } catch (error) {
      if (error.status === 401) return onunauthorized?.();
      const text = errorText(error);
      if (/folder/i.test(error.message)) folderError = text;
      else urlError = text;
    } finally {
      submitting = false;
    }
  }

  async function cancel() {
    try {
      job = await api.cancelClone();
    } catch (error) {
      urlError = errorText(error);
    }
  }

  function startOver() {
    job = { status: 'idle' };
    url = '';
    folder = '';
    tick().then(() => urlField?.focus());
  }

  function onWindowKey(event) {
    if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
    if (document.querySelector('dialog[open]')) return;
    if (event.target instanceof HTMLElement && event.target.matches('input, textarea, select')) return;
    if (event.key === 'c') urlField?.focus();
    else if (event.key === 'r') refresh();
    else return;
    event.preventDefault();
  }

  async function resumeRunningClone() {
    try {
      const current = await api.cloneStatus();
      if (current.status === 'running' && current.kind === 'clone') {
        job = current;
        poll();
      }
    } catch (error) {
      if (error.status === 401) onunauthorized?.();
    }
  }

  onMount(async () => {
    await refresh();
    await resumeRunningClone();
    await tick();
    document.getElementById('list-repos')?.focus();
  });
  onDestroy(() => clearTimeout(pollTimer));
</script>

<svelte:window onkeydown={onWindowKey} />

<div class="workspace" id="main">
  <div class="list">
    <Panel
      id="repos"
      title="Repositories"
      {items}
      {cursor}
      empty={!loaded ? 'Loading…' : listError || `No repositories in ${root} yet. Clone one to start.`}
      onmove={(i) => (cursor = i)}
      onactivate={(item) => onopen(item.name)}
      onfocus={() => {}}
      keys={{ Enter: (item) => item && onopen(item.name), ' ': (item) => item && onopen(item.name) }}
    >
      {#snippet actions()}
        <button class="icon-btn" type="button" onclick={refresh} aria-label="Refresh repository list" title="Refresh (r)">
          <Icon name="arrow-clockwise" />
        </button>
      {/snippet}
      {#snippet row(item)}
        <span class="repo-icon" aria-hidden="true"><Icon name="folder" size={16} /></span>
        <code class="repo-name">{item.name === '.' ? `${root} (workspace root)` : item.name}</code>
        <button class="open-link" type="button" tabindex="-1" onclick={() => onopen(item.name)}>Open</button>
      {/snippet}
    </Panel>
  </div>

  <section class="clone" aria-labelledby="clone-title">
    <h2 id="clone-title">Clone a repository</h2>
    <p class="lead">Copies a remote repository into <code>{root}</code>. Private repositories use the credentials already saved in git on this computer.</p>

    {#if job.status === 'idle' || job.status === 'failed' || job.status === 'cancelled'}
      <form onsubmit={clone} novalidate>
        <fieldset class="method">
          <legend class="field-label">Clone with</legend>
          <div class="segmented">
            {#each [['https', 'HTTPS'], ['ssh', 'SSH']] as [value, label]}
              <label class="seg" class:on={method === value} class:off={!protocols.includes(value)}>
                <input
                  type="radio"
                  name="method"
                  {value}
                  checked={method === value}
                  disabled={!protocols.includes(value)}
                  onchange={() => chooseMethod(value)}
                />
                {label}
              </label>
            {/each}
          </div>
          <p class="field-help">
            {method === 'https'
              ? 'HTTPS uses your git credential manager (Keychain, Git Credential Manager).'
              : 'SSH uses your SSH key or ssh-agent. The server must accept SSH connections.'}
          </p>
        </fieldset>

        <div class="field-row">
          <label class="field-label" for="clone-url">Repository URL</label>
          <input
            id="clone-url"
            class="field mono"
            type="text"
            inputmode="url"
            bind:this={urlField}
            bind:value={url}
            placeholder={EXAMPLES[method]}
            autocomplete="off"
            autocapitalize="off"
            spellcheck="false"
            aria-invalid={urlError ? 'true' : undefined}
            aria-describedby={urlError ? 'clone-url-error' : undefined}
            aria-keyshortcuts="c"
          />
          {#if urlError}<p class="field-error" id="clone-url-error">{urlError}</p>{/if}
        </div>

        <div class="field-row">
          <label class="field-label" for="clone-folder">Folder (optional)</label>
          <input
            id="clone-folder"
            class="field mono"
            type="text"
            bind:value={folder}
            placeholder={suggested || 'app'}
            autocomplete="off"
            autocapitalize="off"
            spellcheck="false"
            aria-invalid={folderError ? 'true' : undefined}
            aria-describedby="clone-folder-help{folderError ? ' clone-folder-error' : ''}"
          />
          <p class="field-help" id="clone-folder-help">
            Inside {root}. Leave empty to use <code>{suggested || 'the repository name'}</code>; use <code>team/app</code> for a subfolder.
          </p>
          {#if folderError}<p class="field-error" id="clone-folder-error">{folderError}</p>{/if}
        </div>

        {#if job.status === 'failed'}
          <div class="outcome error" role="alert">
            <Icon name="x-circle" />
            <div>
              <p><strong>Clone failed.</strong> {job.error}</p>
              <p class="field-help">To test access from a terminal: <code>npm run doctor -- --remote &lt;url&gt;</code></p>
            </div>
          </div>
        {:else if job.status === 'cancelled'}
          <p class="field-help" role="status">The last clone was cancelled.</p>
        {/if}

        <div class="form-actions">
          <button class="btn primary" type="submit" disabled={submitting} aria-busy={submitting}>Clone repository</button>
        </div>
      </form>
    {:else if running}
      <div class="progress-block" aria-live="polite">
        <p class="progress-head"><code>{job.folder}</code><span>{job.percent}%</span></p>
        <div class="bar" role="progressbar" aria-label="Clone progress" aria-valuemin="0" aria-valuemax="100" aria-valuenow={job.percent}>
          <span style:transform="scaleX({job.percent / 100})"></span>
        </div>
        <p class="field-help">{job.stage}</p>
        <div class="form-actions">
          <button class="btn" type="button" onclick={cancel}>Cancel clone</button>
        </div>
      </div>
    {:else}
      <div class="outcome ok" role="status">
        <Icon name="check-circle" />
        <p>Cloned into <code>{job.folder}</code>.</p>
      </div>
      <div class="form-actions">
        <button class="btn" type="button" onclick={startOver}>Clone another</button>
        <button class="btn primary" type="button" onclick={() => onopen(job.folder)}>Open repository</button>
      </div>
    {/if}
  </section>
</div>

<style>
  .workspace {
    display: grid;
    grid-template-columns: minmax(280px, 1fr) minmax(0, 520px);
    gap: 12px;
    min-height: 0;
    padding: 12px;
  }
  .list {
    display: grid;
    min-height: 0;
  }
  .repo-icon {
    display: inline-flex;
    color: var(--muted);
  }
  .repo-name {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    color: var(--ink);
    font-size: 13px;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .open-link {
    padding: 2px 8px;
    border: 1px solid transparent;
    border-radius: var(--r-xs);
    background: transparent;
    color: var(--body);
    font-size: 12px;
    font-weight: 500;
    cursor: pointer;
  }
  .open-link:hover {
    border-color: var(--hairline-strong);
    color: var(--ink);
  }

  .clone {
    align-self: start;
    max-height: 100%;
    overflow: auto;
    padding: 24px;
    border: 1px solid var(--hairline);
    border-radius: var(--r-lg);
    background: var(--card);
  }
  h2 {
    color: var(--ink);
    font-size: 22px;
    font-weight: 400;
    letter-spacing: -0.11px;
    line-height: 1.3;
  }
  .lead {
    margin: 6px 0 24px;
  }
  .lead code,
  .field-help code,
  .outcome code,
  .progress-head code {
    color: var(--ink);
    font-size: 12px;
    overflow-wrap: anywhere;
  }
  form {
    display: grid;
    gap: 20px;
  }
  .method {
    margin: 0;
    padding: 0;
    border: 0;
  }
  .segmented {
    display: inline-flex;
    margin: 6px 0;
    padding: 3px;
    border: 1px solid var(--hairline-strong);
    border-radius: var(--r-md);
    background: var(--canvas-soft);
  }
  .seg {
    position: relative;
    display: inline-flex;
    align-items: center;
    min-height: 34px;
    padding: 0 16px;
    border-radius: var(--r-sm);
    color: var(--body);
    font-size: 13px;
    font-weight: 500;
    cursor: pointer;
    transition: background-color var(--ease);
  }
  .seg input {
    position: absolute;
    opacity: 0;
    pointer-events: none;
  }
  .seg.on {
    background: var(--card);
    box-shadow: inset 0 0 0 1px var(--control-border);
    color: var(--ink);
  }
  .seg.off {
    opacity: 0.45;
    cursor: not-allowed;
  }
  .seg:has(input:focus-visible) {
    outline: 2px solid var(--ink);
    outline-offset: 1px;
  }
  .field-row {
    display: grid;
    gap: 6px;
  }
  .mono {
    font-family: var(--mono);
    font-size: 13px;
    font-variant-ligatures: none;
  }
  .form-actions {
    display: flex;
    flex-wrap: wrap;
    justify-content: flex-end;
    gap: 8px;
  }
  .outcome {
    display: flex;
    gap: 10px;
    align-items: flex-start;
    padding: 12px 14px;
    border: 1px solid var(--hairline-strong);
    border-radius: var(--r-md);
    background: var(--canvas-soft);
    overflow-wrap: anywhere;
  }
  .outcome.error {
    color: var(--error-text);
  }
  .outcome.error strong {
    font-weight: 600;
  }
  .outcome.ok {
    margin-bottom: 20px;
    color: var(--success-text);
  }
  .outcome p {
    color: var(--ink);
  }
  .progress-block {
    display: grid;
    gap: 10px;
  }
  .progress-head {
    display: flex;
    justify-content: space-between;
    gap: 12px;
    color: var(--ink);
    font: 500 13px var(--mono);
    font-variant-numeric: tabular-nums;
  }
  .bar {
    height: 6px;
    overflow: hidden;
    border-radius: 9999px;
    background: var(--hairline);
  }
  .bar span {
    display: block;
    height: 100%;
    background: var(--ink);
    transform-origin: left;
    transition: transform 300ms ease-out;
  }

  @media (max-width: 899px) {
    .workspace {
      grid-template-columns: minmax(0, 1fr);
      grid-template-rows: minmax(240px, 1fr) auto;
      overflow-y: auto;
      padding: 8px;
    }
    .clone {
      max-height: none;
      padding: 20px 16px;
    }
    .seg {
      min-height: 44px;
    }
    .open-link {
      display: none;
    }
  }
</style>
