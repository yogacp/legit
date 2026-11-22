<script>
  import { api, errorText } from './lib/api.js';

  let { accounts = [] } = $props();

  let host = $state('');
  let port = $state('');
  let busy = $state(false);
  let scan = $state(null);
  let error = $state('');
  let note = $state('');

  // A connected account's host may carry a port ("git.example.com:8443"); ssh needs it apart
  const quick = $derived.by(() => {
    const list = [{ host: 'gitlab.com', port: '' }, { host: 'github.com', port: '' }];
    for (const account of accounts) {
      const [name, p = ''] = account.host.split(':');
      if (!list.some((q) => q.host === name && q.port === p)) list.push({ host: name, port: p });
    }
    return list;
  });
  const blocked = $derived(Boolean(scan && (scan.alreadyTrusted || scan.conflict || scan.verified?.matches === false)));

  async function run(nextHost, nextPort) {
    if (busy) return;
    host = nextHost;
    port = nextPort ?? '';
    busy = true;
    error = '';
    note = '';
    scan = null;
    try {
      scan = await api.scanSshHost(nextHost.trim(), nextPort ? Number(nextPort) : undefined);
    } catch (err) {
      error = errorText(err);
    } finally {
      busy = false;
    }
  }

  async function trust() {
    if (busy || !scan) return;
    busy = true;
    error = '';
    try {
      const result = await api.trustSshHost(scan.scanId);
      note = `Added ${result.host}${result.port === 22 ? '' : `:${result.port}`} to ~/.ssh/known_hosts.`;
      scan = null;
    } catch (err) {
      error = errorText(err);
      scan = null;
      document.getElementById('ssh-host')?.focus();
    } finally {
      busy = false;
    }
  }
</script>

<div class="trust">
  <p class="name" id="ssh-trust-label">Trust a host</p>
  <p class="help">
    SSH only connects to a host it already trusts, and Legit cannot ask you. Scan the host, compare its fingerprints with the ones the host publishes, and add it to
    <code>~/.ssh/known_hosts</code>.
  </p>
  <div class="host-buttons" role="group" aria-labelledby="ssh-trust-label">
    {#each quick as q (q.host + q.port)}
      <button class="btn small" type="button" disabled={busy} onclick={() => run(q.host, q.port)}>{q.host}{q.port ? `:${q.port}` : ''}</button>
    {/each}
  </div>
  <form class="scan" onsubmit={(event) => (event.preventDefault(), run(host, port))}>
    <div class="field-row">
      <label class="field-label" for="ssh-host">Host</label>
      <input id="ssh-host" class="field mono" type="text" bind:value={host} maxlength="253" placeholder="git.example.com" autocomplete="off" autocapitalize="off" spellcheck="false" required />
    </div>
    <div class="field-row port">
      <label class="field-label" for="ssh-port">Port</label>
      <input id="ssh-port" class="field mono" type="number" bind:value={port} min="1" max="65535" placeholder="22" autocomplete="off" />
    </div>
    <button class="btn" type="submit" disabled={busy || host.trim() === ''} aria-busy={busy}>Scan host</button>
  </form>

  {#if error}<p class="status error" role="alert">{error}</p>{/if}
  {#if note}<p class="status" role="status">{note}</p>{/if}

  {#if scan}
    <div class="result" role="group" aria-label="Host keys of {scan.host}">
      <p class="who"><code>{scan.host}{scan.port === 22 ? '' : `:${scan.port}`}</code> presented these keys:</p>
      <table>
        <thead><tr><th scope="col">Type</th><th scope="col">Fingerprint</th></tr></thead>
        <tbody>
          {#each scan.keys as key (key.type)}
            <tr><td>{key.type}</td><td><code>{key.fingerprint}</code></td></tr>
          {/each}
        </tbody>
      </table>
      {#if scan.verified?.matches === false}
        <p class="status error" role="alert"><strong>Do not trust this host.</strong> These keys do not match what {scan.verified.source} publishes for {scan.host}. Someone may be intercepting this connection.</p>
      {:else if scan.conflict}
        <p class="status error" role="alert"><strong>A different key is already recorded for this host.</strong> Legit never replaces it. This can mean the host was reinstalled, or that someone is intercepting the connection. Ask the host's administrator.</p>
      {:else if scan.alreadyTrusted}
        <p class="status" role="status">{scan.host} is already trusted. Nothing to add.</p>
      {:else}
        {#if scan.verified?.matches === true}
          <p class="status" role="status">These match what {scan.verified.source} publishes for {scan.host}.</p>
        {:else}
          <p class="help">Compare these with the fingerprints published by the host before trusting it.</p>
        {/if}
        <button class="btn" type="button" disabled={busy} aria-busy={busy} onclick={trust}>Trust this host</button>
      {/if}
      {#if blocked}<button class="btn small" type="button" onclick={() => (scan = null)}>Close</button>{/if}
    </div>
  {/if}
</div>

<style>
  .trust {
    margin: 0 0 16px;
  }
  .name {
    margin: 0 0 6px;
    color: var(--ink);
    font-size: 14px;
    font-weight: 500;
  }
  .help,
  .status {
    margin: 0 0 10px;
    color: var(--muted);
    font-size: 13px;
  }
  .status.error {
    color: var(--error-text);
  }
  .status strong {
    font-weight: 600;
  }
  .help code {
    color: var(--ink);
    font-size: 12px;
    font-weight: 500;
  }
  .host-buttons {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin-bottom: 12px;
  }
  .btn.small {
    min-height: 34px;
    padding: 0 12px;
    font-size: 13px;
  }
  .scan {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-end;
    gap: 10px;
    margin-bottom: 10px;
  }
  .scan .field-row {
    flex: 1 1 220px;
    max-width: 320px;
  }
  .scan .port {
    flex: 0 0 96px;
  }
  .result {
    max-width: 640px;
    padding: 12px 0 0;
    border-top: 1px solid var(--hairline-soft);
  }
  .who {
    margin: 0 0 6px;
    color: var(--body);
    font-size: 13px;
  }
  table {
    width: 100%;
    margin: 0 0 12px;
    border-collapse: collapse;
    font-size: 12px;
  }
  th,
  td {
    padding: 6px 12px 6px 0;
    border-bottom: 1px solid var(--hairline-soft);
    text-align: left;
    vertical-align: top;
  }
  th {
    color: var(--muted);
    font-weight: 500;
  }
  td code {
    overflow-wrap: anywhere;
    font-variant-ligatures: none;
  }
  @media (max-width: 899px) {
    .btn.small {
      min-height: 44px;
    }
  }
</style>
