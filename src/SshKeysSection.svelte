<script>
  import { onMount } from 'svelte';
  import { api, errorText } from './lib/api.js';
  import SshHostsSection from './SshHostsSection.svelte';

  const TYPES = [
    ['ed25519', 'Ed25519'],
    ['rsa', 'RSA 4096'],
  ];

  let loading = $state(true);
  let info = $state(null);
  let accounts = $state([]);
  let error = $state('');
  let note = $state('');
  let creating = $state(false);
  let busy = $state(false);
  let type = $state('ed25519');
  let name = $state('');
  let nameEdited = $state(false);
  let comment = $state('');
  let passphrase = $state('');
  let formError = $state('');
  let shown = $state('');
  let agentFor = $state('');
  let agentPass = $state('');
  let agentKeychain = $state(false);
  let agentBusy = $state(false);
  let agentError = $state('');

  const gitlabAccounts = $derived(accounts.filter((a) => a.kind === 'gitlab'));

  async function load() {
    try {
      info = await api.sshKeys();
      error = '';
      if (!nameEdited && info.suggested) name = info.suggested[type];
      if (comment === '' && info.defaultComment) comment = info.defaultComment;
    } catch (err) {
      error = errorText(err);
    } finally {
      loading = false;
    }
  }

  async function loadAccounts() {
    try {
      accounts = (await api.hostedAccounts()).accounts;
    } catch {
      accounts = [];
    }
  }

  function chooseType(next) {
    type = next;
    if (!nameEdited && info?.suggested) name = info.suggested[next];
  }

  async function create(event) {
    event.preventDefault();
    if (busy) return;
    busy = true;
    formError = '';
    note = '';
    try {
      const result = await api.createSshKey({ type, name: name.trim(), comment: comment.trim() || undefined, passphrase: passphrase || undefined });
      passphrase = '';
      creating = false;
      nameEdited = false;
      await load();
      shown = result.key.name;
      note = `Created ${result.key.name}. Copy its public key and add it to your host.`;
    } catch (err) {
      passphrase = '';
      formError = errorText(err);
      document.getElementById('ssh-name')?.focus();
    } finally {
      busy = false;
    }
  }

  async function copy(key) {
    try {
      await navigator.clipboard.writeText(key.publicKey);
      note = `Copied the public key of ${key.name}.`;
    } catch {
      shown = key.name;
      note = 'The clipboard is not available here. Select the key text and copy it.';
    }
  }

  function openAgentForm(key) {
    agentFor = key.name;
    agentPass = '';
    agentKeychain = false;
    agentError = '';
    setTimeout(() => document.getElementById(`ssh-agent-pass-${key.name}`)?.focus());
  }

  function closeAgentForm() {
    agentPass = '';
    agentError = '';
    const name = agentFor;
    agentFor = '';
    setTimeout(() => document.getElementById(`ssh-agent-open-${name}`)?.focus());
  }

  async function addToAgent(event) {
    event.preventDefault();
    if (agentBusy) return;
    agentBusy = true;
    agentError = '';
    const name = agentFor;
    const secret = agentPass;
    agentPass = '';
    try {
      await api.addSshKeyToAgent(name, secret, agentKeychain);
      agentFor = '';
      await load();
      note = `${name} is loaded in ssh-agent. It stays there until you log out or restart.`;
    } catch (err) {
      agentError = errorText(err);
      document.getElementById(`ssh-agent-pass-${name}`)?.focus();
    } finally {
      agentBusy = false;
    }
  }

  async function openHost(host, account) {
    note = '';
    try {
      await api.openSshHost(host, account);
    } catch (err) {
      error = errorText(err);
    }
  }

  onMount(() => {
    load();
    loadAccounts();
  });
</script>

{#if loading}
  <p class="status">Checking…</p>
{:else if error && !info}
  <p class="status error" role="alert">{error}</p>
{:else if !info?.available}
  <p class="help">SSH keys can be created here when Legit runs on your own computer: the desktop app, or the server started on this machine. They are not available in Docker.</p>
{:else}
  <p class="help">
    A host such as GitLab or GitHub needs the <strong>public</strong> half of a key. Legit only ever reads <code>.pub</code> files in
    <code>~/.ssh</code>; the private key stays where it is and is never shown or sent anywhere, and an existing key is never replaced.
  </p>

  {#if info.keys.length > 0}
    <ul class="keys" aria-label="Public keys in ~/.ssh">
      {#each info.keys as key (key.name)}
        <li>
          <div class="summary">
            <div class="id">
              <code class="name">{key.name}</code>
              <span class="kind">{key.type === 'ed25519' ? 'Ed25519' : key.type === 'rsa' ? `RSA ${key.bits}` : key.type.toUpperCase()}</span>
              {#if !key.hasPrivate}<span class="kind">no private key here</span>{/if}
              {#if key.inAgent}<span class="kind loaded">Loaded in ssh-agent</span>{/if}
            </div>
            <p class="fp"><code>{key.fingerprint}</code>{#if key.comment}<span class="comment">{key.comment}</span>{/if}</p>
          </div>
          <div class="actions">
            <button class="btn small" type="button" onclick={() => copy(key)}>Copy public key</button>
            <button class="btn small" type="button" aria-expanded={shown === key.name} onclick={() => (shown = shown === key.name ? '' : key.name)}>
              {shown === key.name ? 'Hide' : 'Show'}
            </button>
            {#if key.hasPrivate && !key.inAgent && info.agent === 'available' && agentFor !== key.name}
              <button class="btn small" type="button" id="ssh-agent-open-{key.name}" onclick={() => openAgentForm(key)}>Add to ssh-agent…</button>
            {/if}
          </div>
          {#if key.hasPrivate && !key.inAgent && info.agent === 'unavailable'}
            <p class="agent-help">No ssh-agent is running in this session. Start one, or run <code>ssh-add</code> in a terminal.</p>
          {/if}
          {#if agentFor === key.name}
            <form class="agent" onsubmit={addToAgent}>
              <div class="field-row">
                <label class="field-label" for="ssh-agent-pass-{key.name}">Passphrase of {key.name}</label>
                <input id="ssh-agent-pass-{key.name}" class="field" type="password" bind:value={agentPass} maxlength="256" autocomplete="new-password" aria-describedby="ssh-agent-help-{key.name}" />
                <p class="field-help" id="ssh-agent-help-{key.name}">Leave it empty if the key has no passphrase. It is used once to load the key and is not kept by Legit.</p>
              </div>
              {#if info.keychainSupported}
                <label class="check">
                  <input type="checkbox" bind:checked={agentKeychain} />
                  Remember the passphrase in the macOS keychain
                </label>
              {/if}
              {#if agentError}<p class="field-error" role="alert">{agentError}</p>{/if}
              <div class="form-actions">
                <button class="btn small" type="button" onclick={closeAgentForm}>Cancel</button>
                <button class="btn small" type="submit" disabled={agentBusy} aria-busy={agentBusy}>Add to ssh-agent</button>
              </div>
            </form>
          {/if}
          {#if shown === key.name}
            <textarea class="field key-text" readonly rows="3" spellcheck="false" aria-label="Public key {key.name}" onfocus={(e) => e.currentTarget.select()}>{key.publicKey}</textarea>
          {/if}
        </li>
      {/each}
    </ul>
  {:else}
    <p class="help">There is no public key in <code>~/.ssh</code> yet.</p>
  {/if}

  <SshHostsSection accounts={gitlabAccounts} />

  <div class="hosts">
    <p class="name" id="ssh-hosts-label">Add a key to a host</p>
    <div class="host-buttons" role="group" aria-labelledby="ssh-hosts-label">
      <button class="btn small" type="button" onclick={() => openHost('gitlab')}>gitlab.com</button>
      <button class="btn small" type="button" onclick={() => openHost('github')}>github.com</button>
      {#each gitlabAccounts as account (account.id)}
        {#if account.host !== 'gitlab.com'}
          <button class="btn small" type="button" onclick={() => openHost('gitlab', account.id)}>{account.host}</button>
        {/if}
      {/each}
    </div>
    <p class="help">Opens the page in your browser where a new key is pasted. Legit does not upload anything.</p>
  </div>

  {#if note}<p class="status" role="status">{note}</p>{/if}
  {#if error}<p class="status error" role="alert">{error}</p>{/if}

  {#if !creating}
    <button class="btn" type="button" onclick={() => ((creating = true), (formError = ''))}>Create a new key…</button>
  {:else}
    <form class="create" onsubmit={create}>
      <fieldset class="types">
        <legend class="field-label">Type</legend>
        <div class="segmented">
          {#each TYPES as [value, label]}
            <label class="seg" class:on={type === value}>
              <input type="radio" name="ssh-type" {value} checked={type === value} onchange={() => chooseType(value)} />
              {label}
            </label>
          {/each}
        </div>
        <p class="field-help">Ed25519 is short and fast and is accepted by current hosts. Choose RSA only for a host that does not accept it.</p>
      </fieldset>

      <div class="field-row">
        <label class="field-label" for="ssh-name">File name</label>
        <input id="ssh-name" class="field mono" type="text" bind:value={name} oninput={() => (nameEdited = true)} maxlength="64" autocomplete="off" autocapitalize="off" spellcheck="false" required aria-describedby="ssh-name-help" />
        <p class="field-help" id="ssh-name-help">Created in <code>~/.ssh</code>. Starts with <code>id_</code>; lowercase letters, digits and underscores, like <code>id_ed25519_work</code>.</p>
      </div>

      <div class="field-row">
        <label class="field-label" for="ssh-comment">Comment</label>
        <input id="ssh-comment" class="field" type="text" bind:value={comment} maxlength="100" autocomplete="off" autocapitalize="off" spellcheck="false" aria-describedby="ssh-comment-help" />
        <p class="field-help" id="ssh-comment-help">A label stored in the public key, so you can tell keys apart on the host.</p>
      </div>

      <div class="field-row">
        <label class="field-label" for="ssh-passphrase">Passphrase</label>
        <input id="ssh-passphrase" class="field" type="password" bind:value={passphrase} maxlength="256" autocomplete="new-password" disabled={!info.passphraseSupported} aria-describedby="ssh-passphrase-help" />
        <p class="field-help" id="ssh-passphrase-help">
          {#if !info.passphraseSupported}
            Passphrases are not supported on this system; run <code>ssh-keygen</code> in a terminal for a protected key.
          {:else if passphrase === ''}
            Without one, anyone who gets the private key file can use it. At least 5 characters.
          {:else}
            Asked whenever the key is used, unless your ssh-agent holds it.
          {/if}
        </p>
      </div>

      {#if formError}<p class="field-error" role="alert">{formError}</p>{/if}
      <div class="form-actions">
        <button class="btn" type="button" onclick={() => ((creating = false), (passphrase = ''), (formError = ''))}>Cancel</button>
        <button class="btn primary" type="submit" disabled={busy || name.trim() === ''} aria-busy={busy}>Create key</button>
      </div>
    </form>
  {/if}
{/if}

<style>
  .help,
  .status {
    margin: 0 0 12px;
    color: var(--muted);
    font-size: 13px;
  }
  .status.error {
    color: var(--error-text);
  }
  .help code,
  .help strong {
    color: var(--ink);
    font-size: 12px;
    font-weight: 500;
  }
  .keys {
    margin: 0 0 16px;
    padding: 0;
    list-style: none;
    border-top: 1px solid var(--hairline-soft);
  }
  .keys li {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 8px 16px;
    padding: 10px 0;
    border-bottom: 1px solid var(--hairline-soft);
  }
  .summary {
    min-width: 0;
    flex: 1 1 280px;
  }
  .id {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 4px 10px;
  }
  .name {
    color: var(--ink);
    font-size: 13px;
    font-weight: 500;
  }
  .kind {
    color: var(--muted);
    font-size: 12px;
  }
  .fp {
    margin: 2px 0 0;
    overflow-wrap: anywhere;
    color: var(--muted);
    font-size: 12px;
  }
  .fp code {
    font-size: 12px;
    font-variant-ligatures: none;
  }
  .comment {
    margin-left: 10px;
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }
  .loaded {
    color: var(--ink);
  }
  .agent,
  .agent-help {
    flex: 1 1 100%;
    margin: 0;
  }
  .agent-help {
    color: var(--muted);
    font-size: 12px;
  }
  .agent {
    display: grid;
    gap: 10px;
    max-width: 420px;
  }
  .check {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    min-height: 36px;
    color: var(--ink);
    font-size: 13px;
    cursor: pointer;
  }
  .check input {
    width: 18px;
    height: 18px;
    accent-color: var(--primary);
  }
  .key-text {
    flex: 1 1 100%;
    font-family: var(--mono);
    font-size: 12px;
    font-variant-ligatures: none;
    overflow-wrap: anywhere;
  }
  .btn.small {
    min-height: 34px;
    padding: 0 12px;
    font-size: 13px;
  }
  .hosts {
    margin: 0 0 16px;
  }
  .hosts .name {
    margin: 0 0 6px;
    color: var(--ink);
    font-size: 14px;
    font-weight: 500;
  }
  .host-buttons {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin-bottom: 8px;
  }
  .create {
    display: grid;
    gap: 14px;
    max-width: 520px;
    margin-top: 4px;
  }
  .types {
    margin: 0;
    padding: 0;
    border: 0;
  }
  .segmented {
    display: inline-flex;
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
  .seg:has(input:focus-visible) {
    outline: 2px solid var(--ink);
    outline-offset: 1px;
  }
  .form-actions {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
  }
  @media (max-width: 899px) {
    .seg,
    .btn.small {
      min-height: 44px;
    }
  }
</style>
