<script>
  import { onMount, tick } from 'svelte';
  import Icon from './Icon.svelte';
  import { api, errorText } from './lib/api.js';
  import { connectHosted, disconnectHosted, isDesktop } from './lib/desktop.js';

  let { onpick, onunauthorized } = $props();

  const desktop = isDesktop();
  const KINDS = [
    ['gitlab', 'GitLab'],
    ['github', 'GitHub'],
  ];
  const TOKEN_HELP = {
    gitlab: 'A personal access token with the read_api and read_repository scopes (GitLab › Preferences › Access tokens). read_api lists your repositories; read_repository lets Legit clone them.',
    github: 'A fine-grained token with read access to metadata and contents (GitHub › Settings › Developer settings), or a classic token with the repo scope. Contents access lets Legit clone.',
  };

  let loading = $state(true);
  let accounts = $state([]);
  let current = $state('');
  let adding = $state(false);
  let kind = $state('gitlab');
  let url = $state('https://');
  let token = $state('');
  let busy = $state(false);
  let error = $state('');
  let query = $state('');
  let repos = $state([]);
  let nextPage = $state(null);
  let listing = $state(false);
  let confirmDisconnect = $state(false);
  let timer;
  let seq = 0;

  const account = $derived(accounts.find((a) => a.id === current));

  function fail(err) {
    if (err?.status === 401 && err.message === 'Unauthorized') return onunauthorized?.();
    error = errorText(err);
  }

  async function loadAccounts(select) {
    try {
      accounts = (await api.hostedAccounts()).accounts;
      current = accounts.some((a) => a.id === (select ?? current)) ? (select ?? current) : (accounts[0]?.id ?? '');
    } catch (err) {
      fail(err);
    } finally {
      loading = false;
    }
  }

  // The app hands the account to the server just before it answers, but the server reads it a moment later
  async function verify(id) {
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await api.hostedVerify(id);
      } catch (err) {
        if (err.status !== 404 || attempt >= 4) throw err;
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
    }
  }

  async function submitConnect(event) {
    event.preventDefault();
    if (busy) return;
    busy = true;
    error = '';
    let id = null;
    try {
      id = await connectHosted({ kind, url: url.trim(), token: token.trim() });
      token = '';
      await verify(id);
      adding = false;
      await loadAccounts(id);
    } catch (err) {
      token = '';
      if (id) await disconnectHosted(id).catch(() => {});
      error = errorText(err);
    } finally {
      busy = false;
    }
  }

  async function disconnect() {
    if (!account || busy) return;
    busy = true;
    error = '';
    try {
      await disconnectHosted(account.id);
      confirmDisconnect = false;
      repos = [];
      await loadAccounts();
    } catch (err) {
      error = errorText(err);
    } finally {
      busy = false;
    }
  }

  async function list({ append = false } = {}) {
    if (!current) return;
    const mine = ++seq;
    listing = true;
    error = '';
    try {
      const result = await api.hostedRepos(current, query.trim(), append ? (nextPage ?? 1) : 1);
      if (mine !== seq) return;
      repos = append ? [...repos, ...result.repos] : result.repos;
      nextPage = result.nextPage;
    } catch (err) {
      if (mine === seq) fail(err);
    } finally {
      if (mine === seq) listing = false;
    }
  }

  $effect(() => {
    current;
    query;
    clearTimeout(timer);
    if (!current) {
      repos = [];
      return;
    }
    timer = setTimeout(() => list(), query === '' ? 0 : 300);
    return () => clearTimeout(timer);
  });

  // The form opens ready to type in
  $effect(() => {
    if (!desktop || loading || !(accounts.length === 0 || adding)) return;
    const field = kind === 'gitlab' ? 'hosted-url' : 'hosted-token';
    tick().then(() => document.getElementById(field)?.focus());
  });

  onMount(() => loadAccounts());
</script>

<div class="hosted">
  {#if !desktop}
    <div class="panel">
      <h3>Connect a hosted account</h3>
      <p class="lead">Hosted accounts work in the desktop app, where the access token is kept in the system keychain. Clone by pasting a URL in the Local view.</p>
    </div>
  {:else if loading}
    <p class="status">Loading…</p>
  {:else if accounts.length === 0 || adding}
    <form class="panel" onsubmit={submitConnect}>
      <h3>Connect a hosted account</h3>
      <p class="lead">Legit lists your repositories from GitLab or GitHub so you can clone one. The token is kept in the system keychain. Legit uses it to list repositories and to sign in when you clone from that host.</p>
      <div class="grid">
        <div>
          <label class="field-label" for="hosted-kind">Service</label>
          <select id="hosted-kind" class="field" bind:value={kind}>
            {#each KINDS as [value, label] (value)}<option {value}>{label}</option>{/each}
          </select>
        </div>
        {#if kind === 'gitlab'}
          <div>
            <label class="field-label" for="hosted-url">Address</label>
            <input id="hosted-url" class="field" type="text" bind:value={url} placeholder="https://gitlab.example.com" autocomplete="off" autocapitalize="off" spellcheck="false" />
          </div>
        {/if}
      </div>
      <label class="field-label" for="hosted-token">Access token</label>
      <input id="hosted-token" class="field" type="password" bind:value={token} autocomplete="off" autocapitalize="off" spellcheck="false" aria-describedby="hosted-token-help" />
      <p class="help" id="hosted-token-help">{TOKEN_HELP[kind]}</p>
      {#if error}<p class="error" role="alert">{error}</p>{/if}
      <div class="actions">
        {#if accounts.length > 0}<button class="btn" type="button" onclick={() => ((adding = false), (error = ''))}>Cancel</button>{/if}
        <button class="btn primary" type="submit" disabled={busy || token.trim() === '' || (kind === 'gitlab' && url.trim() === '')} aria-busy={busy}>Connect</button>
      </div>
    </form>
  {:else}
    <div class="bar">
      <label class="sr-only" for="hosted-account">Account</label>
      <select id="hosted-account" class="field account" bind:value={current}>
        {#each accounts as a (a.id)}<option value={a.id}>{a.host}{a.kind === 'github' ? ' (GitHub)' : ''}</option>{/each}
      </select>
      <button class="btn small" type="button" onclick={() => ((adding = true), (error = ''))}>Add account</button>
      <button class="btn small" type="button" onclick={() => (confirmDisconnect = true)}>Disconnect</button>
    </div>
    {#if confirmDisconnect}
      <div class="confirm" role="group" aria-label="Confirm disconnecting">
        <p>Disconnect {account?.host}? Its token is deleted from the system keychain. The token itself stays valid on the host until you revoke it there.</p>
        <div class="actions">
          <button class="btn small" type="button" onclick={() => (confirmDisconnect = false)}>Cancel</button>
          <button class="btn small danger" type="button" disabled={busy} onclick={disconnect}>Disconnect</button>
        </div>
      </div>
    {/if}
    <div class="search">
      <span class="search-icon" aria-hidden="true"><Icon name="magnifying-glass" size={18} /></span>
      <label class="sr-only" for="hosted-search">Find a repository</label>
      <input id="hosted-search" type="text" bind:value={query} placeholder="Find a repository" autocomplete="off" autocapitalize="off" spellcheck="false" />
    </div>
    <ul class="repos" aria-label="Repositories of {account?.host}" aria-busy={listing}>
      {#each repos as repo (repo.fullName)}
        <li>
          <button type="button" class="repo" onclick={() => onpick(repo.httpsUrl)}>
            <span class="name">{repo.fullName}</span>
            {#if repo.private}<span class="badge">private</span>{/if}
            {#if repo.description}<span class="desc">{repo.description}</span>{/if}
          </button>
        </li>
      {:else}
        <li class="status">{listing ? 'Loading repositories…' : error ? '' : query.trim() ? `No repository matches “${query.trim()}”.` : 'No repositories.'}</li>
      {/each}
      {#if nextPage}
        <li class="more"><button class="btn small" type="button" disabled={listing} onclick={() => list({ append: true })}>Load more</button></li>
      {/if}
    </ul>
    {#if error}<p class="error" role="alert">{error}</p>{/if}
  {/if}
</div>

<style>
  .hosted {
    display: flex;
    flex: 1 1 auto;
    flex-direction: column;
    min-height: 0;
  }
  .panel {
    display: grid;
    gap: 8px;
    padding: 20px 24px 24px;
    overflow-y: auto;
  }
  h3 {
    margin: 0;
    color: var(--ink);
    font-size: 20px;
    font-weight: 400;
    letter-spacing: -0.2px;
  }
  .lead,
  .help {
    margin: 0;
    color: var(--muted);
    font-size: 13px;
  }
  .grid {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 2fr);
    gap: 12px;
  }
  .panel .field {
    margin-top: 4px;
  }
  .actions {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
    margin-top: 8px;
  }
  .error {
    margin: 4px 16px;
    color: var(--error-text);
    font-size: 13px;
  }
  .panel .error {
    margin: 0;
  }
  .status {
    margin: 0;
    padding: 16px;
    color: var(--muted);
    list-style: none;
  }
  .bar {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    align-items: center;
    padding: 12px 16px 0;
  }
  .account {
    flex: 1;
    min-width: 0;
    height: 36px;
    padding: 0 10px;
  }
  .btn.small {
    height: 34px;
    padding: 0 12px;
    font-size: 13px;
  }
  .confirm {
    margin: 12px 16px 0;
    padding: 12px;
    border: 1px solid var(--hairline);
    border-radius: var(--r-md);
    background: var(--canvas-soft);
    font-size: 13px;
  }
  .confirm p {
    margin: 0 0 8px;
  }
  .search {
    position: relative;
    margin: 12px 16px 0;
  }
  .search-icon {
    position: absolute;
    top: 50%;
    left: 12px;
    display: inline-flex;
    color: var(--muted);
    transform: translateY(-50%);
  }
  .search input {
    width: 100%;
    height: 40px;
    padding: 0 12px 0 38px;
    border: 1px solid var(--control-border);
    border-radius: var(--r-md);
    background: var(--card);
    color: var(--ink);
  }
  .repos {
    flex: 1 1 auto;
    min-height: 120px;
    margin: 8px 0 0;
    padding: 0 8px 8px;
    overflow-y: auto;
    list-style: none;
  }
  .repo {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    gap: 2px 8px;
    width: 100%;
    padding: 8px;
    border: 0;
    border-radius: var(--r-sm);
    background: transparent;
    color: var(--ink);
    text-align: left;
    cursor: pointer;
  }
  .repo:hover,
  .repo:focus-visible {
    background: var(--hairline-soft);
  }
  .name {
    overflow: hidden;
    font: 500 13px var(--mono);
    font-variant-ligatures: none;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .badge {
    padding: 0 6px;
    border: 1px solid var(--hairline-strong);
    border-radius: var(--r-xs);
    color: var(--body);
    font: 400 11px/18px var(--sans);
  }
  .desc {
    grid-column: 1 / -1;
    overflow: hidden;
    color: var(--muted);
    font-size: 12px;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .more {
    padding: 8px;
    text-align: center;
  }
  @media (max-width: 599px) {
    .grid {
      grid-template-columns: minmax(0, 1fr);
    }
  }
</style>
