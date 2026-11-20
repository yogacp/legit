<script>
  import Icon from './Icon.svelte';

  // multiselect: Cmd/Ctrl+click toggles, Shift+click and Shift+Arrow select a range, Esc clears; the owner keeps the keys
  let { id, title, note = '', items, cursor, empty, onmove, onactivate, onfocus, keys = {}, actions, row, multiselect = false, picked = [], onpick } = $props();

  let list;
  let anchor = null;

  const isPicked = (item) => multiselect && picked.includes(item.key);
  const rangeKeys = (from, to) => items.slice(Math.min(from, to), Math.max(from, to) + 1).map((item) => item.key);

  $effect(() => {
    if (items.length === 0) return;
    document.getElementById(`${id}-opt-${cursor}`)?.scrollIntoView({ block: 'nearest' });
  });

  const STEP = { j: 1, ArrowDown: 1, k: -1, ArrowUp: -1, PageDown: 10, PageUp: -10 };

  function onkeydown(event) {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const last = items.length - 1;
    if (multiselect && event.shiftKey && (event.key === 'ArrowDown' || event.key === 'ArrowUp') && last >= 0) {
      event.preventDefault();
      anchor ??= cursor;
      const next = Math.min(Math.max(cursor + (event.key === 'ArrowDown' ? 1 : -1), 0), last);
      onmove(next);
      onpick(rangeKeys(anchor, next));
    } else if (multiselect && event.key === 'Escape' && picked.length > 0) {
      event.preventDefault();
      event.stopPropagation();
      anchor = null;
      onpick([]);
    } else if (Object.hasOwn(STEP, event.key)) {
      event.preventDefault();
      if (last >= 0) onmove(Math.min(Math.max(cursor + STEP[event.key], 0), last));
    } else if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault();
      if (last >= 0) onmove(event.key === 'Home' ? 0 : last);
    } else if (Object.hasOwn(keys, event.key)) {
      event.preventDefault();
      keys[event.key](items[cursor]);
    }
  }

  function select(index) {
    onmove(index);
    list.focus();
  }

  function onclick(event, index) {
    if (multiselect && (event.metaKey || event.ctrlKey)) {
      const key = items[index].key;
      onpick(picked.includes(key) ? picked.filter((k) => k !== key) : [...picked, key]);
      anchor = index;
    } else if (multiselect && event.shiftKey) {
      onpick(rangeKeys(anchor ?? cursor, index));
    } else {
      if (multiselect && picked.length > 0) onpick([]);
      anchor = index;
    }
    select(index);
  }
</script>

<section class="panel" data-panel={id} aria-labelledby="{id}-title">
  <header>
    <h2 id="{id}-title">{title}<span class="count">{items.length}</span>{#if note}<span class="note">{note}</span>{/if}</h2>
    <div class="actions">{@render actions?.()}</div>
  </header>
  <ul
    bind:this={list}
    id="list-{id}"
    class="list"
    role="listbox"
    tabindex="0"
    aria-labelledby="{id}-title"
    aria-multiselectable={multiselect || undefined}
    aria-activedescendant={items.length > 0 ? `${id}-opt-${cursor}` : undefined}
    {onkeydown}
    onfocus={() => onfocus(id)}
  >
    {#each items as item, index (item.key)}
      {#if item.group && item.group !== items[index - 1]?.group}
        <li class="group" role="presentation" aria-hidden="true">{item.group}</li>
      {/if}
      <!-- svelte-ignore a11y_click_events_have_key_events, a11y_interactive_supports_focus -->
      <li
        id="{id}-opt-{index}"
        class="opt"
        class:sel={index === cursor}
        class:picked={isPicked(item)}
        role="option"
        aria-selected={multiselect && picked.length > 0 ? isPicked(item) : index === cursor}
        onclick={(event) => onclick(event, index)}
        onmousedown={(event) => multiselect && event.shiftKey && event.preventDefault()}
        ondblclick={() => onactivate?.(item)}
      >
        {@render row(item)}
        {#if isPicked(item)}<span class="pick" aria-hidden="true"><Icon name="check" size={14} /></span>{/if}
      </li>
    {:else}
      <li class="empty" role="presentation">{empty}</li>
    {/each}
  </ul>
</section>

<style>
  .panel {
    display: flex;
    flex-direction: column;
    min-height: 0;
    border: 1px solid var(--hairline);
    border-radius: var(--r-lg);
    background: var(--card);
    overflow: hidden;
    transition: border-color var(--ease);
  }
  .panel:focus-within {
    border-color: var(--ink);
  }
  header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    min-height: 40px;
    padding: 4px 8px 4px 16px;
    border-bottom: 1px solid var(--hairline);
  }
  h2 {
    display: flex;
    align-items: baseline;
    gap: 8px;
    color: var(--ink);
    font-size: 11px;
    font-weight: 600;
    letter-spacing: 0.88px;
    text-transform: uppercase;
  }
  .count {
    color: var(--muted);
    font: 400 12px var(--mono);
    letter-spacing: 0;
  }
  .note {
    color: var(--ink);
    font: 500 12px var(--sans);
    letter-spacing: 0;
    text-transform: none;
  }
  .actions {
    display: flex;
    gap: 2px;
  }
  .list {
    flex: 1;
    min-height: 0;
    margin: 0;
    padding: 4px 0;
    overflow-y: auto;
    list-style: none;
    outline: none;
  }
  .group {
    padding: 8px 16px 4px;
    color: var(--muted);
    font-size: 11px;
    font-weight: 600;
    letter-spacing: 0.88px;
    text-transform: uppercase;
  }
  .opt {
    position: relative;
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 32px;
    padding: 4px 16px;
    cursor: default;
    transition: background-color var(--ease);
  }
  .opt:hover,
  .opt.sel {
    background: var(--hairline-soft);
  }
  .panel:focus-within .opt.sel {
    background: var(--hairline);
  }
  .list:focus-visible .opt.sel::before {
    content: '';
    position: absolute;
    inset: 0 auto 0 0;
    width: 3px;
    background: var(--ink);
  }
  .opt.picked,
  .panel:focus-within .opt.picked {
    background: var(--surface-strong);
  }
  .pick {
    display: inline-flex;
    flex: none;
    margin-left: auto;
    color: var(--ink);
  }
  .empty {
    padding: 12px 16px;
    color: var(--muted);
  }
  @media (pointer: coarse), (max-width: 899px) {
    .opt {
      min-height: 44px;
    }
  }
</style>
