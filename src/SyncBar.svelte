<script>
  import { onDestroy, onMount } from 'svelte';
  import ContextMenu from './ContextMenu.svelte';
  import Dialog from './Dialog.svelte';
  import Icon from './Icon.svelte';
  import { errorText } from './lib/api.js';

  let { repoApi, status, onchanged, onnotice, onunauthorized } = $props();

  const PROTECTED = new Set(['main', 'master']);
  const DONE_TEXT = { fetch: 'Fetched', pull: 'Pulled', push: 'Pushed' };
  // The same pattern the server uses to tell a refused login from other failures
  const AUTH_FAILURE = /could not read (Username|Password)|terminal prompts disabled|Authentication failed|HTTP Basic: Access denied|returned error: 40[13]/i;

  let job = $state({ status: 'idle' });
  let failure = $state(null);
  let menu = $state(null);
  let forceOpen = $state(false);
  let forceName = $state('');
  let forceError = $state('');
  let pollTimer;
  // Id of this repository's job that this window saw running; only its end is announced here
  let watched = null;
  // The request that started the job with this id, so a failed one can be sent again
  let sent = null;

  const branch = $derived(status?.branch && status.branch !== '(detached)' ? status.branch : null);
  const running = $derived(job.status === 'running');
  const busyElsewhere = $derived(running && !job.here ? `Waiting for a ${job.kind} in another tab or window` : '');
  const canForce = $derived(Boolean(branch) && !PROTECTED.has(branch));

  async function poll() {
    clearTimeout(pollTimer);
    try {
      job = await repoApi.syncJob();
    } catch (error) {
      if (error.status === 401) return onunauthorized?.();
      return;
    }
    if (job.status === 'running') {
      if (job.here) watched = job.id;
      pollTimer = setTimeout(poll, job.here ? 600 : 1500);
      return;
    }
    if (!job.here || job.id !== watched) return;
    watched = null;
    if (!['fetch', 'pull', 'push'].includes(job.kind)) return;
    if (job.status === 'done') {
      failure = null;
      onnotice?.('ok', `${DONE_TEXT[job.kind]}${job.branch ? ` ${job.branch}` : ''}${job.kind === 'push' && job.remote ? ` to ${job.remote}` : ''}`);
    } else if (job.status === 'failed') {
      const diverged = job.kind === 'pull' && /fast-forward|diverg/i.test(job.error ?? '');
      const rejected = job.kind === 'push' && /rejected|non-fast-forward|fetch first/i.test(job.error ?? '');
      failure = {
        kind: job.kind,
        error: job.error,
        diverged,
        rejected,
        // Only a click puts a connected account to use, and only once per failure
        retry: !diverged && !rejected && !job.viaAccount && Boolean(job.accountHost) && AUTH_FAILURE.test(job.error ?? '') ? { host: job.accountHost, body: sent?.id === job.id ? sent.body : { action: job.kind } } : null,
      };
      onnotice?.('error', `${job.kind[0].toUpperCase()}${job.kind.slice(1)} failed: ${job.error}`);
    } else if (job.status === 'cancelled') {
      onnotice?.('ok', `${job.kind} cancelled`);
    }
    onchanged?.();
  }

  async function start(body) {
    failure = null;
    try {
      job = await repoApi.sync(body);
      sent = { id: job.id, body };
      watched = job.id;
      poll();
    } catch (error) {
      if (error.status === 401) return onunauthorized?.();
      onnotice?.('error', errorText(error));
    }
  }

  export function startSync(body) {
    return start(body);
  }

  async function cancel() {
    try {
      job = await repoApi.cancelSync();
    } catch (error) {
      onnotice?.('error', errorText(error));
    }
  }

  // With several remotes the menu also offers each one; the upstream's remote is marked
  async function openPushMenu(event) {
    const rect = event.currentTarget.getBoundingClientRect();
    let names = [];
    try {
      names = (await repoApi.remotes()).remotes;
    } catch (error) {
      if (error.status === 401) return onunauthorized?.();
      onnotice?.('error', `Could not list the remotes: ${errorText(error)}`);
    }
    const upstreamRemote = names.filter((name) => status?.upstream?.startsWith(`${name}/`)).sort((a, b) => b.length - a.length)[0] ?? null;
    const perRemote =
      names.length > 1
        ? [
            { separator: true },
            ...names.map((name) => ({
              label: name === upstreamRemote ? `Push to ${name} (upstream)` : `Push to ${name}`,
              onselect: () => start({ action: 'push', remote: name }),
            })),
          ]
        : [];
    menu = {
      x: rect.left,
      y: rect.bottom + 4,
      items: [
        { label: 'Push', onselect: () => start({ action: 'push' }) },
        { label: 'Push with all tags', onselect: () => start({ action: 'push', tags: true }) },
        ...perRemote,
        { separator: true },
        {
          label: 'Force push (with lease)…',
          danger: true,
          disabled: !canForce,
          reason: branch ? 'Not allowed on main or master' : 'Check out a branch first',
          onselect: openForce,
        },
      ],
    };
  }

  function openForce() {
    forceName = '';
    forceError = '';
    forceOpen = true;
  }

  function submitForce(event) {
    event.preventDefault();
    if (forceName !== branch) {
      forceError = `Type ${branch} exactly to confirm.`;
      return;
    }
    forceOpen = false;
    start({ action: 'push', force: true, confirmName: forceName });
  }

  onMount(poll);
  onDestroy(() => clearTimeout(pollTimer));
</script>

<!-- Another window may have started or finished a job meanwhile -->
<svelte:window onfocus={poll} />

<div class="sync" aria-label="Sync with remote" role="group">
  {#if running && job.here && ['fetch', 'pull', 'push'].includes(job.kind)}
    <div class="progress" aria-live="polite">
      <span class="stage"><span class="kind">{job.kind}</span> {job.stage}</span>
      <div class="bar" role="progressbar" aria-label="{job.kind} progress" aria-valuemin="0" aria-valuemax="100" aria-valuenow={job.percent}>
        <span style:transform="scaleX({job.percent / 100})"></span>
      </div>
      <button class="btn small" type="button" onclick={cancel}>Cancel</button>
    </div>
  {:else}
    {#if busyElsewhere}
      <span class="hint" role="status">{busyElsewhere}</span>
    {:else if failure?.diverged}
      <span class="hint">Branches diverged:</span>
      <button class="btn small" type="button" onclick={() => start({ action: 'pull', mode: 'merge' })}>Pull with merge</button>
      <button class="btn small" type="button" onclick={() => start({ action: 'pull', mode: 'rebase' })}>Pull with rebase</button>
    {:else if failure?.rejected && canForce}
      <button class="btn small danger-outline" type="button" onclick={openForce}>Force push…</button>
    {:else if failure?.retry}
      {#if failure.kind === 'push'}
        <span class="hint note">Pushing needs a token with write access (GitLab: write_repository; GitHub: repo, or write access to Contents).</span>
      {/if}
      <button class="btn small" type="button" disabled={running} onclick={() => start({ ...failure.retry.body, useAccount: true })}>
        Retry with your {failure.retry.host} account
      </button>
    {/if}
    <button class="btn small" type="button" disabled={running} onclick={() => start({ action: 'fetch' })} title="git fetch --all --prune">
      <Icon name="arrow-clockwise" size={16} />Fetch
    </button>
    <button class="btn small" type="button" disabled={running || !branch} onclick={() => start({ action: 'pull' })} title="Fast-forward only">
      <Icon name="arrow-down" size={16} />Pull{#if status?.behind}<span class="count">{status.behind}</span>{/if}
    </button>
    <span class="split">
      <button class="btn small joined-left" type="button" disabled={running || !branch} onclick={() => start({ action: 'push' })}>
        <Icon name="arrow-up" size={16} />Push{#if status?.ahead}<span class="count">{status.ahead}</span>{/if}
      </button>
      <button
        class="btn small joined-right"
        type="button"
        disabled={running || !branch}
        aria-label="More push options"
        aria-haspopup="menu"
        aria-expanded={menu ? 'true' : 'false'}
        onclick={openPushMenu}
      >
        <Icon name="caret-down" size={14} />
      </button>
    </span>
  {/if}
</div>

{#if menu}
  <ContextMenu x={menu.x} y={menu.y} items={menu.items} label="Push options" onclose={() => (menu = null)} />
{/if}

{#if forceOpen}
  <Dialog title="Force push {branch}?" onclose={() => (forceOpen = false)}>
    <form onsubmit={submitForce} novalidate>
      <p class="dialog-text">
        This replaces <code>{branch}</code> on the remote with your local branch, using <code>--force-with-lease</code>: it stops if someone pushed since your last
        fetch. Commits only on the remote will be lost.
      </p>
      <label class="field-label" for="force-name">Type <code>{branch}</code> to confirm</label>
      <input
        id="force-name"
        class="field confirm-field"
        type="text"
        bind:value={forceName}
        autocomplete="off"
        autocapitalize="off"
        spellcheck="false"
        aria-invalid={forceError ? 'true' : undefined}
        aria-describedby={forceError ? 'force-error' : undefined}
      />
      {#if forceError}<p class="field-error" id="force-error">{forceError}</p>{/if}
      <div class="dialog-actions">
        <button class="btn" type="button" onclick={() => (forceOpen = false)}>Cancel</button>
        <button class="btn danger" type="submit">Force push</button>
      </div>
    </form>
  </Dialog>
{/if}

<style>
  .sync {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: flex-end;
    gap: 6px;
  }
  :global(.btn.small) {
    height: 32px;
    padding: 0 10px;
    font-size: 13px;
    gap: 6px;
  }
  .count {
    min-width: 18px;
    padding: 0 5px;
    border-radius: 9999px;
    background: var(--surface-strong);
    font: 500 11px/18px var(--mono);
    font-variant-numeric: tabular-nums;
    text-align: center;
  }
  .split {
    display: inline-flex;
  }
  .joined-left {
    border-top-right-radius: 0;
    border-bottom-right-radius: 0;
  }
  .joined-right {
    margin-left: -1px;
    padding: 0 6px;
    border-top-left-radius: 0;
    border-bottom-left-radius: 0;
  }
  .hint {
    color: var(--body);
    font-size: 13px;
  }
  .note {
    flex: 1 1 100%;
    text-align: right;
  }
  .danger-outline {
    color: var(--error-text);
  }
  .progress {
    display: flex;
    align-items: center;
    gap: 10px;
    min-width: 0;
  }
  .stage {
    min-width: 0;
    max-width: 280px;
    overflow: hidden;
    color: var(--body);
    font-size: 12px;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .kind {
    color: var(--ink);
    font-weight: 600;
    text-transform: capitalize;
  }
  .bar {
    width: 120px;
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
  .confirm-field {
    margin: 6px 0 8px;
    font-family: var(--mono);
  }
  .dialog-text code,
  .field-label code {
    color: var(--ink);
  }
  @media (pointer: coarse), (max-width: 899px) {
    :global(.btn.small) {
      height: 44px;
    }
    .joined-right {
      min-width: 44px;
    }
  }
</style>
