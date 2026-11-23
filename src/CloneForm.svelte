<script>
  import { onDestroy, onMount, tick } from 'svelte';
  import Dialog from './Dialog.svelte';
  import FolderPicker from './FolderPicker.svelte';
  import Icon from './Icon.svelte';
  import { api, errorText } from './lib/api.js';
  import { folderFromUrl, protocolOf, toHttps, toSsh } from './lib/remote.js';

  let {
    root,
    protocols = ['https', 'ssh'],
    initialUrl = '',
    autofocus = false,
    openLabel = 'Open repository',
    shortcut = undefined,
    ondone,
    onopen,
    onunauthorized,
  } = $props();

  // The Repositories screen and the repository picker can both show this form at once
  const uid = $props.id();
  const EXAMPLES = { https: 'https://git.example.com/team/app.git', ssh: 'git@git.example.com:team/app.git' };

  let url = $state(initialUrl);
  let preferred = $state('https');
  let folder = $state('');
  // The folder inside the workspace picked with Choose…, kept until the URL gives the repository name to put in it
  let parent = $state(null);
  let parentListed = $state(true);
  let choosing = $state(false);
  let chooseButton = $state();
  let edited = $state(false);
  let urlError = $state('');
  let folderError = $state('');
  let job = $state({ status: 'idle' });
  let submitting = $state(false);
  let urlField = $state();
  let accounts = $state([]);
  let pollTimer;
  // Set while this form watches a running clone; startedHere tells whether this form began it
  let watching = null;

  const detected = $derived(protocolOf(url));
  const method = $derived(detected === 'ssh' ? 'ssh' : detected === 'https' || detected === 'http' ? 'https' : preferred);
  const suggested = $derived(folderFromUrl(url));
  const running = $derived(job.status === 'running');
  const target = $derived(folder.trim() || (parent ? `${parent}/${suggested || 'the repository name'}` : suggested || 'the repository name'));

  // The repository list shows repositories up to two folders deep; a deeper one opens after the clone but is not listed
  const UNLISTED = 'Legit lists repositories up to two folders deep, so a repository here opens after cloning but is not in the repository list.';
  const unlisted = $derived(parent !== null && !edited ? !parentListed : folder.trim().split('/').filter(Boolean).length > 2);

  // A chosen folder fills the Folder field with <folder>/<name> until the person types there themselves
  $effect(() => {
    if (parent !== null && !edited) folder = parent && suggested ? `${parent}/${suggested}` : '';
  });
  // A clone over https from the host of a connected account logs in with that account; the server decides, this only says so
  const account = $derived.by(() => {
    if (method !== 'https') return null;
    try {
      const { host } = new URL(url.trim());
      return accounts.find((a) => a.cloneHost === host.toLowerCase()) ?? null;
    } catch {
      return null;
    }
  });

  export function focus() {
    urlField?.focus();
  }

  function chosen(_path, listing) {
    parent = listing.rel;
    parentListed = listing.listed !== false;
    edited = false;
    closeChooser();
  }

  function closeChooser() {
    choosing = false;
    tick().then(() => chooseButton?.focus());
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
      return;
    }
    const seen = watching;
    watching = null;
    if (job.status === 'done' && seen && job.id === seen.id) ondone?.(job.folder, { startedHere: seen.startedHere });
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
      watching = { id: job.id, startedHere: true };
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
    parent = null;
    parentListed = true;
    edited = false;
    tick().then(() => urlField?.focus());
  }

  async function resumeRunningClone() {
    try {
      const current = await api.cloneStatus();
      if (current.status === 'running' && current.kind === 'clone') {
        job = current;
        watching = { id: current.id, startedHere: false };
        poll();
      }
    } catch (error) {
      if (error.status === 401) onunauthorized?.();
    }
  }

  async function loadAccounts() {
    try {
      accounts = (await api.hostedAccounts()).accounts;
    } catch {
      accounts = [];
    }
  }

  onMount(async () => {
    loadAccounts();
    await resumeRunningClone();
    if (autofocus && !running) {
      await tick();
      urlField?.focus();
    }
  });
  onDestroy(() => clearTimeout(pollTimer));
</script>

{#if job.status === 'idle' || job.status === 'failed' || job.status === 'cancelled'}
  <form onsubmit={clone} novalidate>
    <fieldset class="method">
      <legend class="field-label">Clone with</legend>
      <div class="segmented">
        {#each [['https', 'HTTPS'], ['ssh', 'SSH']] as [value, label]}
          <label class="seg" class:on={method === value} class:off={!protocols.includes(value)}>
            <input
              type="radio"
              name="{uid}-method"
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
      <label class="field-label" for="{uid}-url">Repository URL</label>
      <input
        id="{uid}-url"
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
        aria-describedby={[urlError && `${uid}-url-error`, account && `${uid}-url-account`].filter(Boolean).join(' ') || undefined}
        aria-keyshortcuts={shortcut}
      />
      {#if account}<p class="field-help" id="{uid}-url-account">Signs in with your connected {account.host} account.</p>{/if}
      {#if urlError}<p class="field-error" id="{uid}-url-error">{urlError}</p>{/if}
    </div>

    <div class="field-row">
      <label class="field-label" for="{uid}-folder">Folder (optional)</label>
      <div class="folder-row">
        <input
          id="{uid}-folder"
          class="field mono"
          type="text"
          bind:value={folder}
          oninput={() => (edited = folder.trim() !== '')}
          placeholder={suggested || 'app'}
          autocomplete="off"
          autocapitalize="off"
          spellcheck="false"
          aria-invalid={folderError ? 'true' : undefined}
          aria-describedby="{uid}-folder-help{folderError ? ` ${uid}-folder-error` : ''}"
        />
        <button class="btn" type="button" bind:this={chooseButton} aria-label="Choose a destination folder" onclick={() => (choosing = true)}>Choose…</button>
      </div>
      <p class="field-help" id="{uid}-folder-help">
        Inside {root}. Leave empty to use <code>{suggested || 'the repository name'}</code>; use <code>team/app</code> for a subfolder.
      </p>
      {#if parent !== null || folder.trim() !== ''}
        <p class="field-help" role="status">Will be cloned into <code>{root}/{target}</code>{#if unlisted}. {UNLISTED}{/if}</p>
      {/if}
      {#if folderError}<p class="field-error" id="{uid}-folder-error">{folderError}</p>{/if}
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
    <button class="btn primary" type="button" onclick={() => onopen(job.folder)}>{openLabel}</button>
  </div>
{/if}

{#if choosing}
  <Dialog title="Choose where to clone" wide onclose={closeChooser}>
    <FolderPicker
      browse={api.workspaceFolders}
      mkdir={api.createWorkspaceFolder}
      showSuggestions={false}
      unlistedNote={UNLISTED}
      chooseLabel="Use this folder"
      cannotChoose="Cloned repositories need a folder you can write to"
      onchoose={chosen}
      oncancel={closeChooser}
      {onunauthorized}
    />
  </Dialog>
{/if}

<style>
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
  .folder-row {
    display: flex;
    gap: 8px;
  }
  .folder-row .field {
    flex: 1;
    min-width: 0;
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
    .seg {
      min-height: 44px;
    }
  }
</style>
