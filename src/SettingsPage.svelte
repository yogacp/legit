<script>
  import { onMount } from 'svelte';
  import Icon from './Icon.svelte';
  import { setTheme, theme } from './lib/theme.svelte.js';

  let { meta, onclose, onchangeworkspace, onshortcuts } = $props();

  const THEMES = [
    ['system', 'System'],
    ['light', 'Light'],
    ['dark', 'Dark'],
  ];

  let heading = $state();

  function onWindowKey(event) {
    if (event.key !== 'Escape' || event.defaultPrevented || document.querySelector('dialog[open]')) return;
    event.preventDefault();
    onclose();
  }

  onMount(() => heading?.focus());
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

  <section aria-labelledby="settings-about">
    <h2 id="settings-about">About</h2>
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

  @media (max-width: 899px) {
    .settings {
      padding-top: 20px;
    }
    .seg {
      min-height: 44px;
    }
  }
</style>
