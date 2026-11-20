<script>
  import { onMount, untrack } from 'svelte';
  import Dialog from './Dialog.svelte';
  import { errorText, repoApi } from './lib/api.js';

  let { repo, onclose, onunauthorized } = $props();

  const api = repoApi(untrack(() => repo));
  let hook = $state(null);
  let error = $state('');
  let busy = $state(false);

  async function call(work) {
    busy = true;
    error = '';
    try {
      hook = await work();
    } catch (err) {
      if (err.status === 401) onunauthorized?.();
      error = errorText(err);
    } finally {
      busy = false;
    }
  }

  onMount(() => call(api.aiHook));
</script>

<Dialog title="Record AI models in {repo}" {onclose} wide>
  <p class="dialog-text">
    A post-commit hook writes the model of every commit Claude Code makes in this repository to git notes (<code>refs/notes/ai</code>), where
    History finds it even after Claude Code has deleted its logs. Commits you make yourself get no note. Notes stay on this computer unless
    you push them with <code>git push origin refs/notes/ai</code>.
  </p>

  {#if !hook && !error}
    <p class="state">Checking the hooks of this repository…</p>
  {:else if hook?.blocked}
    <p class="dialog-text">{hook.blocked} Legit leaves it alone; add this line to that hook to record the models:</p>
    <pre class="line">{hook.line}</pre>
  {:else if hook?.installed}
    <p class="state on">Recording is on for this repository. If Legit moves to another folder, turn it off and on again.</p>
  {/if}
  {#if error}<p class="field-error" role="alert">{error}</p>{/if}

  <div class="dialog-actions">
    <button class="btn" type="button" onclick={onclose}>Close</button>
    {#if hook && !hook.blocked}
      {#if hook.installed}
        <button class="btn" type="button" disabled={busy} aria-busy={busy} onclick={() => call(() => api.setAiHook('remove'))}>Stop recording</button>
      {:else}
        <button class="btn primary" type="button" disabled={busy} aria-busy={busy} onclick={() => call(() => api.setAiHook('install'))}>Record AI models</button>
      {/if}
    {/if}
  </div>
</Dialog>

<style>
  .dialog-text code {
    color: var(--ink);
    font-size: 12px;
  }
  .state {
    margin-bottom: 20px;
    color: var(--muted);
  }
  .state.on {
    color: var(--success-text);
  }
  .line {
    margin: -8px 0 20px;
    padding: 10px 12px;
    overflow-x: auto;
    border: 1px solid var(--hairline);
    border-radius: var(--r-md);
    background: var(--canvas-soft);
    color: var(--ink);
    font: 400 12px var(--mono);
    white-space: pre;
  }
  .field-error {
    margin-bottom: 16px;
  }
</style>
