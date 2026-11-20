<script>
  import { onMount } from 'svelte';
  import Dialog from './Dialog.svelte';
  import { errorText } from './lib/api.js';

  // base: a commit from History ({ hash, label }); without it a new branch starts at the current HEAD (startLabel)
  let { repoApi, branches, worktrees, base = null, startLabel, onclose, oncreated } = $props();

  const used = $derived(new Set(worktrees.map((w) => w.branch).filter(Boolean)));
  const free = $derived(branches.map((b) => b.name).filter((name) => !used.has(name)));
  const mainName = $derived(worktrees.find((w) => w.main)?.name ?? null);
  // The workspace root, or a repository reached from outside the workspace, has no sibling folder to suggest
  const prefix = $derived(mainName && mainName !== '.' && !/^([a-zA-Z]:)?[\\/]/.test(mainName) ? `${mainName}-` : '');

  let mode = $state('new');
  let newName = $state('');
  let existingChoice = $state(null);
  let folderInput = $state(null);
  let error = $state('');
  let busy = $state(false);
  let nameField = $state();

  const existing = $derived(existingChoice ?? free[0] ?? '');
  const branch = $derived(mode === 'new' ? newName.trim() : existing);
  const slug = (name) => name.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
  const folder = $derived(folderInput ?? (branch && prefix ? `${prefix}${slug(branch)}` : ''));
  const canSubmit = $derived(branch !== '' && folder.trim() !== '' && !busy);

  async function submit(event) {
    event.preventDefault();
    if (!canSubmit) return;
    busy = true;
    error = '';
    try {
      const result = await repoApi.addWorktree({
        branch,
        create: mode === 'new',
        ...(mode === 'new' && base ? { base: base.hash } : {}),
        folder: folder.trim(),
      });
      oncreated(result.name);
    } catch (err) {
      error = errorText(err);
    } finally {
      busy = false;
    }
  }

  onMount(() => nameField?.focus());
</script>

<Dialog title={base ? `New worktree at ${base.label}` : 'New worktree'} {onclose}>
  <form class="form" onsubmit={submit}>
    {#if !base}
      <fieldset class="choice">
        <legend class="field-label">Branch</legend>
        <label><input type="radio" name="worktree-branch" value="new" bind:group={mode} /> New branch</label>
        <label class:off={free.length === 0}>
          <input type="radio" name="worktree-branch" value="existing" bind:group={mode} disabled={free.length === 0} /> Existing branch
        </label>
      </fieldset>
    {/if}

    {#if mode === 'new'}
      <div>
        <label class="field-label" for="worktree-new-branch">{base ? 'New branch' : 'Branch name'}</label>
        <input
          id="worktree-new-branch"
          class="field"
          type="text"
          bind:this={nameField}
          bind:value={newName}
          placeholder="feature/short-name"
          maxlength="200"
          autocomplete="off"
          autocapitalize="off"
          spellcheck="false"
          aria-describedby="worktree-start"
        />
        <p class="field-help" id="worktree-start">Starts from <code>{base?.label ?? startLabel}</code></p>
      </div>
    {:else}
      <div>
        <label class="field-label" for="worktree-existing">Branch</label>
        <select id="worktree-existing" class="field" value={existing} onchange={(e) => (existingChoice = e.currentTarget.value)} aria-describedby="worktree-free">
          {#each free as name (name)}<option value={name}>{name}</option>{/each}
        </select>
        <p class="field-help" id="worktree-free">Branches already checked out in a worktree are not listed.</p>
      </div>
    {/if}

    <div>
      <label class="field-label" for="worktree-folder">Folder</label>
      <input
        id="worktree-folder"
        class="field"
        type="text"
        value={folder}
        oninput={(e) => (folderInput = e.currentTarget.value)}
        placeholder="shop-feature"
        maxlength="1000"
        autocomplete="off"
        autocapitalize="off"
        spellcheck="false"
        aria-describedby="worktree-folder-help"
      />
      <p class="field-help" id="worktree-folder-help">A new folder inside the workspace. The worktree opens in a new tab.</p>
    </div>

    {#if error}<p class="field-error" role="alert">{error}</p>{/if}

    <div class="dialog-actions">
      <button class="btn" type="button" onclick={onclose}>Cancel</button>
      <button class="btn primary" type="submit" disabled={!canSubmit} aria-busy={busy}>Create worktree</button>
    </div>
  </form>
</Dialog>

<style>
  .form {
    display: grid;
    gap: 16px;
  }
  .form .field {
    margin-top: 6px;
  }
  .form .field-help {
    margin-top: 4px;
  }
  .field-help code {
    color: var(--ink);
    font-size: 12px;
  }
  .choice {
    display: flex;
    flex-wrap: wrap;
    gap: 8px 20px;
    margin: 0;
    padding: 0;
    border: 0;
  }
  .choice legend {
    width: 100%;
    margin-bottom: 6px;
    padding: 0;
  }
  .choice label {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-height: 32px;
    color: var(--ink);
    font-size: 14px;
    cursor: pointer;
  }
  .choice input {
    accent-color: var(--primary);
  }
  .choice label.off {
    color: var(--muted);
    cursor: not-allowed;
  }
  .dialog-actions {
    margin-top: 4px;
  }
</style>
