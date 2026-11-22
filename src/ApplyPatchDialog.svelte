<script>
  import Dialog from './Dialog.svelte';
  import { errorText } from './lib/api.js';

  let { repoApi, onclose, onapplied } = $props();

  const MAX_BYTES = 900 * 1024;
  const MODES = [
    ['working', 'Apply to the working copy', 'The changes appear as edits you can review and commit.'],
    ['index', 'Apply and stage', 'The changes are also added to the staging area.'],
    ['commits', 'Apply as commits', 'Keeps each commit, with its author and message. Needs a patch made by Create Patch or git format-patch, and a clean working copy.'],
  ];

  let patch = $state('');
  let fileName = $state('');
  let mode = $state('working');
  let check = $state(null);
  let error = $state('');
  let busy = $state(false);
  let timer;
  let seq = 0;

  const canApply = $derived(!busy && check?.files.length > 0 && (mode !== 'commits' || check.mailbox) && check.applies !== false);

  async function examine() {
    const mine = ++seq;
    if (patch.trim() === '') {
      check = null;
      return;
    }
    try {
      const result = await repoApi.checkPatch(patch);
      if (mine !== seq) return;
      check = result;
      error = '';
      if (mode === 'commits' && !result.mailbox) mode = 'working';
    } catch (err) {
      if (mine === seq) {
        check = null;
        error = errorText(err);
      }
    }
  }

  function changed() {
    clearTimeout(timer);
    timer = setTimeout(examine, 350);
  }

  async function chooseFile(event) {
    const file = event.currentTarget.files?.[0];
    if (!file) return;
    if (file.size > MAX_BYTES) {
      error = 'That file is larger than 900 KB. Apply it from a terminal with git apply instead.';
      return;
    }
    fileName = file.name;
    patch = await file.text();
    error = '';
    examine();
  }

  async function submit(event) {
    event.preventDefault();
    if (!canApply) return;
    busy = true;
    error = '';
    try {
      const result = await repoApi.applyPatch(patch, mode);
      onapplied(result.commits ? `Applied ${result.commits} ${result.commits === 1 ? 'commit' : 'commits'}` : `Applied the patch to ${result.files} ${result.files === 1 ? 'file' : 'files'}`);
    } catch (err) {
      error = errorText(err);
    } finally {
      busy = false;
    }
  }
</script>

<Dialog title="Apply a patch" {onclose} wide>
  <form onsubmit={submit}>
    <div class="source">
      <label class="field-label" for="patch-file">Patch file</label>
      <input id="patch-file" type="file" accept=".patch,.diff,.mbox,.txt,text/plain" onchange={chooseFile} />
      {#if fileName}<span class="name">{fileName}</span>{/if}
    </div>
    <label class="field-label" for="patch-text">Or paste the patch</label>
    <textarea id="patch-text" class="field mono" rows="8" bind:value={patch} oninput={changed} spellcheck="false" aria-describedby="patch-help"></textarea>
    <p class="help" id="patch-help">Up to 900 KB. Nothing is changed until you press Apply.</p>

    {#if check}
      <div class="result" role="status">
        {#if check.files.length === 0}
          <p class="bad">{check.problem}</p>
        {:else}
          <p>
            {check.files.length} {check.files.length === 1 ? 'file' : 'files'}{#if check.commits > 0}, {check.commits} {check.commits === 1 ? 'commit' : 'commits'}{/if}.
            {#if check.applies === true}It applies cleanly to the current files.{:else if check.applies === false}It does not apply to the current files.{:else}The commits are tried one after another when you apply.{/if}
          </p>
          {#if check.applies === false && check.problem}<pre class="problem">{check.problem}</pre>{/if}
          <ul class="files">
            {#each check.files.slice(0, 12) as file (file.path)}
              <li><code>{file.path}</code>{#if file.added !== null}<span class="count">+{file.added} −{file.deleted}</span>{:else}<span class="count">binary</span>{/if}</li>
            {/each}
          </ul>
          {#if check.files.length > 12}<p class="help">and {check.files.length - 12} more</p>{/if}
        {/if}
      </div>
    {/if}

    <fieldset class="modes">
      <legend class="field-label">How</legend>
      {#each MODES as [value, label, help] (value)}
        <label class="mode" class:off={value === 'commits' && !check?.mailbox}>
          <input type="radio" name="patch-mode" {value} bind:group={mode} disabled={value === 'commits' && !check?.mailbox} />
          <span><strong>{label}</strong> <span class="help">{help}</span></span>
        </label>
      {/each}
    </fieldset>

    {#if error}<p class="field-error" role="alert">{error}</p>{/if}
    <div class="dialog-actions">
      <button class="btn" type="button" onclick={onclose}>Cancel</button>
      <button class="btn primary" type="submit" disabled={!canApply} aria-busy={busy}>Apply</button>
    </div>
  </form>
</Dialog>

<style>
  .source {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px 12px;
    margin-bottom: 12px;
  }
  .source .field-label {
    flex: none;
  }
  .name {
    color: var(--muted);
    font-size: 13px;
  }
  textarea {
    margin: 6px 0 4px;
  }
  .mono {
    font: 400 12px var(--mono);
    font-variant-ligatures: none;
  }
  .help {
    margin: 0;
    color: var(--muted);
    font-size: 13px;
    font-weight: 400;
  }
  .result {
    margin: 12px 0;
    padding: 10px 12px;
    border: 1px solid var(--hairline);
    border-radius: var(--r-md);
    background: var(--canvas-soft);
    font-size: 13px;
  }
  .result p {
    margin: 0 0 6px;
  }
  .bad {
    color: var(--error-text);
  }
  .problem {
    margin: 0 0 8px;
    color: var(--error-text);
    font: 400 12px var(--mono);
    white-space: pre-wrap;
  }
  .files {
    display: grid;
    gap: 2px;
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .files li {
    display: flex;
    gap: 12px;
    justify-content: space-between;
  }
  code {
    color: var(--ink);
    font-size: 12px;
    overflow-wrap: anywhere;
  }
  .count {
    flex: none;
    color: var(--muted);
    font: 400 12px var(--mono);
  }
  .modes {
    display: grid;
    gap: 6px;
    margin: 12px 0 0;
    padding: 0;
    border: 0;
  }
  .mode {
    display: flex;
    gap: 8px;
    align-items: flex-start;
    color: var(--ink);
    cursor: pointer;
  }
  .mode.off {
    color: var(--muted);
    cursor: not-allowed;
  }
  .mode input {
    margin-top: 3px;
    accent-color: var(--primary);
  }
  .field-error {
    margin: 12px 0 0;
  }
  .dialog-actions {
    margin-top: 16px;
  }
</style>
