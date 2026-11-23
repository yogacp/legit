<script>
  import { onMount } from 'svelte';
  import Dialog from './Dialog.svelte';
  import Icon from './Icon.svelte';
  import { api, errorText } from './lib/api.js';

  let { repo = null, onclose, onunauthorized, onsshkeys = undefined } = $props();

  const STATUS = {
    ok: { icon: 'check-circle', label: 'OK' },
    warn: { icon: 'warning', label: 'Warning' },
    fail: { icon: 'x-circle', label: 'Problem' },
  };

  let data = $state(null);
  let loading = $state(false);
  let deep = $state(false);
  let error = $state('');

  const sections = $derived(
    data
      ? [
          { title: 'This computer', checks: data.system },
          ...(data.repo ? [{ title: 'Repository', name: repo, checks: data.repo }] : []),
        ]
      : [],
  );
  const problems = $derived(sections.flatMap((s) => s.checks).filter((c) => c.status !== 'ok').length);

  async function run(withDeep = false) {
    loading = true;
    deep = withDeep;
    error = '';
    try {
      data = await api.doctor(repo, withDeep);
    } catch (err) {
      if (err.status === 401) return onunauthorized?.();
      error = errorText(err);
    } finally {
      loading = false;
    }
  }

  onMount(() => run());
</script>

<Dialog title="Doctor" {onclose} wide>
  <p class="intro" aria-live="polite">
    {#if loading}
      {deep ? 'Running git fsck. Large repositories can take a few minutes…' : 'Checking git on this computer…'}
    {:else if error}
      <span class="err">{error}</span>
    {:else if data}
      {problems === 0 ? 'Everything looks fine.' : `${problems} item${problems === 1 ? '' : 's'} need attention.`}
    {/if}
  </p>

  <div class="sections" class:stale={loading}>
    {#each sections as section (section.title)}
      <section>
        <h3>{section.title}{#if section.name}{' '}<code>{section.name}</code>{/if}</h3>
        <ul>
          {#each section.checks as check (check.id ?? check.title)}
            <li class="check {check.status}">
              <span class="mark"><Icon name={STATUS[check.status].icon} /></span>
              <div class="text">
                <p class="title">{check.title} <span class="state">{STATUS[check.status].label}</span></p>
                <p class="detail">{check.detail}</p>
                {#if check.fix && check.status !== 'ok'}<p class="fix"><code>{check.fix}</code></p>{/if}
                {#if check.id === 'ssh' && check.status !== 'ok' && onsshkeys}
                  <p class="fix"><button class="btn small" type="button" onclick={onsshkeys}>Create an SSH key…</button></p>
                {/if}
              </div>
            </li>
          {/each}
        </ul>
      </section>
    {/each}
  </div>

  <div class="dialog-actions">
    {#if repo}
      <button class="btn" type="button" disabled={loading} onclick={() => run(true)}>Deep check (git fsck)</button>
    {/if}
    <button class="btn" type="button" disabled={loading} onclick={() => run(false)}>Check again</button>
    <button class="btn" type="button" onclick={onclose}>Close</button>
  </div>
</Dialog>

<style>
  .intro {
    margin: -8px 0 16px;
  }
  .err {
    color: var(--error-text);
  }
  .sections {
    display: grid;
    gap: 20px;
    margin-bottom: 24px;
    transition: opacity var(--ease);
  }
  .sections.stale {
    opacity: 0.55;
  }
  h3 {
    margin: 0 0 6px;
    color: var(--ink);
    font-size: 11px;
    font-weight: 600;
    letter-spacing: 0.88px;
    text-transform: uppercase;
  }
  h3 code {
    margin-left: 4px;
    font-size: 12px;
    font-weight: 500;
    letter-spacing: 0;
    text-transform: none;
  }
  ul {
    margin: 0;
    padding: 0;
    list-style: none;
    border-top: 1px solid var(--hairline);
  }
  .check {
    display: flex;
    gap: 12px;
    padding: 10px 0;
    border-bottom: 1px solid var(--hairline-soft);
  }
  .mark {
    display: inline-flex;
    padding-top: 2px;
  }
  .ok .mark {
    color: var(--success-text);
  }
  .warn .mark {
    color: var(--ink);
  }
  .fail .mark {
    color: var(--error-text);
  }
  .text {
    min-width: 0;
  }
  .title {
    color: var(--ink);
    font-weight: 500;
  }
  .state {
    margin-left: 6px;
    color: var(--muted);
    font-size: 11px;
    font-weight: 600;
    letter-spacing: 0.88px;
    text-transform: uppercase;
  }
  .fail .state {
    color: var(--error-text);
  }
  .detail {
    overflow-wrap: anywhere;
  }
  .fix {
    margin-top: 4px;
  }
  .fix code {
    display: inline-block;
    padding: 2px 6px;
    border-radius: var(--r-xs);
    background: var(--canvas-soft);
    color: var(--ink);
    font-size: 12px;
    overflow-wrap: anywhere;
    user-select: all;
  }
</style>
