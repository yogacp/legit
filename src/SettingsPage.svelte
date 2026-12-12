<script>
  import { onMount } from 'svelte';
  import Icon from './Icon.svelte';
  import { api, errorText } from './lib/api.js';
  import { isDesktop } from './lib/desktop.js';
  import SshKeysSection from './SshKeysSection.svelte';
  import { setTheme, theme } from './lib/theme.svelte.js';

  let { meta, section = null, onclose, onchangeworkspace, onshortcuts } = $props();

  const THEMES = [
    ['system', 'System'],
    ['light', 'Light'],
    ['dark', 'Dark'],
  ];

  let heading = $state();
  let template = $state('');
  let templateSaved = $state('');
  let templateStatus = $state('');
  let agentLogs = $state(null);
  let agentError = $state('');
  let agentBusy = $state(false);
  let poll;

  const agentStatus = $derived.by(() => {
    if (agentError) return agentError;
    if (!agentLogs) return 'Checking…';
    if (agentLogs.indexing) return 'Reading the logs…';
    if (agentLogs.error) return agentLogs.error;
    if (!agentLogs.enabled) return agentLogs.available ? 'Off.' : 'No Claude Code logs on this computer.';
    if (!agentLogs.indexedAt) return 'On. The logs are read the next time history is shown.';
    return `On. ${agentLogs.files} log ${agentLogs.files === 1 ? 'file' : 'files'} read, last at ${new Date(agentLogs.indexedAt).toLocaleTimeString()}.`;
  });

  // Polls only while the server is still reading the logs
  async function loadAgentLogs(work = api.agentLogs) {
    clearTimeout(poll);
    try {
      agentLogs = await work();
      agentError = '';
    } catch (error) {
      agentError = errorText(error);
    }
    if (agentLogs?.indexing) poll = setTimeout(() => loadAgentLogs(), 1000);
  }

  async function loadTemplate() {
    try {
      template = templateSaved = (await api.settings()).commitTemplate;
    } catch (error) {
      templateStatus = errorText(error);
    }
  }

  async function saveTemplate(event) {
    event.preventDefault();
    try {
      template = templateSaved = (await api.setSettings({ commitTemplate: template })).commitTemplate;
      templateStatus = 'Saved.';
    } catch (error) {
      templateStatus = errorText(error);
    }
  }

  async function setAgentLogs(enabled) {
    agentBusy = true;
    await loadAgentLogs(() => api.setAgentLogs(enabled));
    agentBusy = false;
  }

  function onWindowKey(event) {
    if (event.key !== 'Escape' || event.defaultPrevented || document.querySelector('dialog[open]')) return;
    event.preventDefault();
    onclose();
  }

  let sshHeading = $state();
  let aboutSection = $state();
  let aboutHeading = $state();
  let aboutError = $state('');
  const PROJECT_URL = 'https://github.com/yogacp/legit';

  // Opened from a menu item or the Doctor: go straight to that part
  $effect(() => {
    if (section === 'ssh') sshHeading?.focus();
    if (section !== 'about' || !aboutSection) return;
    aboutHeading.focus({ preventScroll: true });
    // About is the last section and the sections above it fill in after mount, so keep it in view until
    // the person scrolls or a few seconds pass
    const scroller = aboutSection.parentElement;
    const reveal = () => aboutSection.scrollIntoView({ block: 'end' });
    const stop = new AbortController();
    const observer = new ResizeObserver(reveal);
    for (const child of scroller.children) observer.observe(child);
    for (const type of ['wheel', 'touchstart', 'keydown', 'pointerdown']) {
      scroller.addEventListener(type, () => stop.abort(), { once: true, passive: true, signal: stop.signal });
    }
    stop.signal.addEventListener('abort', () => observer.disconnect());
    setTimeout(() => stop.abort(), 3000);
    reveal();
    return () => stop.abort();
  });

  // The desktop app's pages cannot open a new window, so the app opens the page for them
  async function openProject(event) {
    if (!isDesktop()) return;
    event.preventDefault();
    aboutError = '';
    try {
      await api.openProjectPage();
    } catch (error) {
      aboutError = errorText(error);
    }
  }

  onMount(() => {
    // The effect above has already moved focus to About when that is what was opened
    if (section !== 'about') heading?.focus();
    loadAgentLogs();
    loadTemplate();
    return () => clearTimeout(poll);
  });
</script>

<svelte:window onkeydown={onWindowKey} />

<main class="settings" id="main" aria-labelledby="settings-title">
  <header class="head">
    <h1 id="settings-title" tabindex="-1" bind:this={heading}>Settings</h1>
    <button class="icon-btn" type="button" onclick={onclose} aria-label="Close settings" title="Close (Esc)">
      <Icon name="x" />
    </button>
  </header>

  <section aria-labelledby="settings-appearance">
    <h2 id="settings-appearance">Appearance</h2>
    <div class="row">
      <div class="label">
        <p class="name" id="theme-label">Theme</p>
        <p class="help">System follows your computer's light or dark setting.</p>
      </div>
      <div class="segmented" role="radiogroup" aria-labelledby="theme-label">
        {#each THEMES as [value, label]}
          <label class="seg" class:on={theme.mode === value}>
            <input type="radio" name="theme" {value} checked={theme.mode === value} onchange={() => setTheme(value)} />
            {label}
          </label>
        {/each}
      </div>
    </div>
  </section>

  <section aria-labelledby="settings-workspace">
    <h2 id="settings-workspace">Workspace</h2>
    <div class="row">
      <div class="label">
        <p class="name">Workspace folder</p>
        <p class="help">
          {#if meta.rootLocked}
            Set by the environment or the command line, so it cannot be changed here.
          {:else}
            Legit lists the repositories in this folder and clones new ones into it.
          {/if}
        </p>
      </div>
      <div class="value">
        <code class="path" title={meta.rootPath ?? ''}>{meta.root ?? 'Not chosen yet'}</code>
        {#if !meta.rootLocked}
          <button class="btn" type="button" onclick={onchangeworkspace}><Icon name="folder" size={16} />Change</button>
        {/if}
      </div>
    </div>
  </section>

  <section aria-labelledby="settings-commit">
    <h2 id="settings-commit">Commit</h2>
    <form onsubmit={saveTemplate}>
      <div class="label wide">
        <p class="name"><label for="commit-template">Default commit template</label></p>
        <p class="help" id="commit-template-help">
          Fills the commit message box when it is empty, in every repository that uses the default. A repository can use its own template or none:
          open its settings with the gear next to the branch button. Lines are committed as written.
        </p>
      </div>
      <textarea id="commit-template" class="field template" rows="5" maxlength="20000" bind:value={template} spellcheck="false" aria-describedby="commit-template-help"
        oninput={() => (templateStatus = '')}></textarea>
      <div class="template-actions">
        <button class="btn" type="submit" disabled={template === templateSaved}>Save template</button>
        <p class="status" role="status" class:error={templateStatus !== '' && templateStatus !== 'Saved.'}>{templateStatus}</p>
      </div>
    </form>
  </section>

  <section aria-labelledby="settings-ai">
    <h2 id="settings-ai">AI models</h2>
    <div class="row">
      <div class="label wide">
        <p class="name" id="agent-logs-label">Read Claude Code logs</p>
        <p class="help" id="agent-logs-help">
          Shows which model made or edited each commit in History, also when the commit message does not say. Legit reads the session logs in
          <code>{agentLogs?.dir ?? '~/.claude/projects'}</code> on this computer and keeps only times, model names and the paths of edited files;
          prompts and code are not kept or shown. Commit messages and git notes are always used.
        </p>
      </div>
      <label class="check">
        <input
          type="checkbox"
          checked={agentLogs?.enabled ?? false}
          disabled={!agentLogs || agentBusy || (!agentLogs.available && !agentLogs.enabled)}
          onchange={(e) => setAgentLogs(e.currentTarget.checked)}
          aria-labelledby="agent-logs-label"
          aria-describedby="agent-logs-help agent-logs-status"
        />
        Use the logs
      </label>
    </div>
    <p class="status" id="agent-logs-status" role="status" class:error={agentError || agentLogs?.error}>{agentStatus}</p>
    <div class="row">
      <div class="label wide">
        <p class="name">Keep the model in git notes</p>
        <p class="help">
          Claude Code deletes old logs. To keep the model of each new commit for good, right-click a repository on the Repositories screen and
          choose <strong>Record AI models…</strong>; Legit then adds a post-commit hook that writes the model of every Claude Code commit to
          <code>refs/notes/ai</code>.
        </p>
      </div>
    </div>
  </section>

  <section aria-labelledby="settings-ssh">
    <h2 id="settings-ssh" tabindex="-1" bind:this={sshHeading}>SSH keys</h2>
    <SshKeysSection />
  </section>

  <section aria-labelledby="settings-keys">
    <h2 id="settings-keys">Keyboard</h2>
    <div class="row">
      <div class="label">
        <p class="name">Keyboard shortcuts</p>
        <p class="help">Every action has a key; press <kbd>?</kbd> anywhere to see them.</p>
      </div>
      <div class="value">
        <button class="btn" type="button" onclick={onshortcuts}>Show shortcuts</button>
      </div>
    </div>
  </section>

  <section aria-labelledby="settings-about" bind:this={aboutSection}>
    <h2 id="settings-about" tabindex="-1" bind:this={aboutHeading}>About</h2>
    <dl class="about">
      <dt>Legit</dt>
      <dd><code>{meta.version}</code></dd>
      <dt>Node.js</dt>
      <dd><code>{meta.node ?? 'unknown'}</code></dd>
      <dt>git</dt>
      <dd><code>{meta.git ?? 'not found'}</code></dd>
      {#if meta.dataDir}
        <dt>Settings folder</dt>
        <dd><code class="path">{meta.dataDir}</code></dd>
      {/if}
    </dl>
    <p class="about-link">
      <a href={PROJECT_URL} target="_blank" rel="noopener noreferrer" onclick={openProject}>View on GitHub<span class="sr-only"> (opens in a new tab)</span></a>
    </p>
    {#if aboutError}<p class="field-error" role="alert">{aboutError}</p>{/if}
  </section>
</main>

<style>
  .settings {
    width: min(760px, 100%);
    margin: 0 auto;
    padding: 32px 16px 40px;
    overflow-y: auto;
  }
  .head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-bottom: 8px;
  }
  h1 {
    color: var(--ink);
    font-size: 26px;
    font-weight: 400;
    letter-spacing: -0.325px;
    line-height: 1.25;
    outline: none;
  }
  h2:focus {
    outline: none;
  }
  section {
    padding: 20px 0;
    border-top: 1px solid var(--hairline);
  }
  h2 {
    margin-bottom: 12px;
    color: var(--muted);
    font-size: 11px;
    font-weight: 600;
    letter-spacing: 0.88px;
    text-transform: uppercase;
  }
  .row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 12px 24px;
  }
  .label {
    min-width: 0;
    max-width: 380px;
  }
  .name {
    color: var(--ink);
    font-weight: 500;
  }
  .label.wide {
    max-width: 520px;
  }
  .help code,
  .help strong {
    color: var(--ink);
    font-size: 12px;
    font-weight: 500;
  }
  .check {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    min-height: 36px;
    color: var(--ink);
    font-size: 14px;
    cursor: pointer;
  }
  .check input {
    width: 18px;
    height: 18px;
    accent-color: var(--primary);
  }
  .template {
    margin-top: 12px;
    font-family: var(--mono);
    font-size: 13px;
    font-variant-ligatures: none;
  }
  .template-actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px 16px;
    margin-top: 12px;
  }
  .template-actions .status {
    margin: 0;
  }
  .status {
    margin: 8px 0 16px;
    color: var(--muted);
    font-size: 13px;
  }
  .status.error {
    color: var(--error-text);
  }
  .help {
    color: var(--muted);
    font-size: 13px;
  }
  .value {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 10px;
    min-width: 0;
  }
  .path {
    min-width: 0;
    overflow-wrap: anywhere;
    color: var(--ink);
    font-size: 13px;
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
  .seg:has(input:focus-visible) {
    outline: 2px solid var(--ink);
    outline-offset: 1px;
  }
  .about {
    display: grid;
    grid-template-columns: max-content minmax(0, 1fr);
    gap: 8px 24px;
    margin: 0;
  }
  .about dt {
    color: var(--muted);
    font-size: 13px;
  }
  .about dd {
    min-width: 0;
    margin: 0;
  }
  .about code {
    color: var(--ink);
    font-size: 13px;
  }
  .about-link {
    margin: 12px 0 0;
    font-size: 13px;
  }

  @media (max-width: 899px) {
    .settings {
      padding-top: 20px;
    }
    .seg {
      min-height: 44px;
    }
  }
</style>
