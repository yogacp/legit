<script>
  import { onDestroy, onMount, tick } from 'svelte';

  let { x, y, items, label, onclose } = $props();

  let menu;
  let left = $state(0);
  let top = $state(0);
  const opener = document.activeElement;

  const enabled = () => [...menu.querySelectorAll('[role="menuitem"]:not([aria-disabled="true"])')];

  function focusAt(index) {
    const list = enabled();
    if (list.length === 0) return;
    list[(index + list.length) % list.length].focus();
  }

  function onkeydown(event) {
    const list = enabled();
    const current = list.indexOf(document.activeElement);
    if (event.key === 'ArrowDown') focusAt(current + 1);
    else if (event.key === 'ArrowUp') focusAt(current - 1);
    else if (event.key === 'Home') focusAt(0);
    else if (event.key === 'End') focusAt(list.length - 1);
    else if (event.key === 'Escape' || event.key === 'Tab') onclose();
    else return;
    event.preventDefault();
    event.stopPropagation();
  }

  function choose(item) {
    if (item.disabled) return;
    onclose();
    item.onselect();
  }

  function onpointerdown(event) {
    if (menu && !menu.contains(event.target)) onclose();
  }

  onMount(async () => {
    left = x;
    top = y;
    await tick();
    const rect = menu.getBoundingClientRect();
    left = Math.max(8, Math.min(x, window.innerWidth - rect.width - 8));
    top = Math.max(8, Math.min(y, window.innerHeight - rect.height - 8));
    focusAt(0);
  });

  onDestroy(() => {
    if (opener instanceof HTMLElement && document.contains(opener)) opener.focus();
  });
</script>

<svelte:window onpointerdowncapture={onpointerdown} onresize={onclose} onblur={onclose} />

<div class="menu" role="menu" aria-label={label} tabindex="-1" bind:this={menu} style:left="{left}px" style:top="{top}px" {onkeydown}>
  {#each items as item, i (i)}
    {#if item.separator}
      <div class="sep" role="separator"></div>
    {:else}
      <div
        class="item"
        class:danger={item.danger}
        role="menuitem"
        tabindex="-1"
        aria-disabled={item.disabled ? 'true' : undefined}
        title={item.disabled && item.reason ? item.reason : undefined}
        onclick={() => choose(item)}
        onkeydown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), choose(item))}
      >
        <span>{item.label}</span>
        {#if item.hint}<kbd>{item.hint}</kbd>{/if}
      </div>
    {/if}
  {/each}
</div>

<style>
  .menu {
    position: fixed;
    z-index: 50;
    min-width: 240px;
    max-width: min(360px, calc(100vw - 16px));
    padding: 6px;
    border: 1px solid var(--hairline-strong);
    border-radius: var(--r-md);
    background: var(--card);
    color: var(--ink);
    outline: none;
  }
  .item {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
    min-height: 32px;
    padding: 4px 10px;
    border-radius: var(--r-sm);
    font-size: 13px;
    cursor: default;
    outline: none;
    transition: background-color var(--ease);
  }
  .item:hover,
  .item:focus-visible,
  .item:focus {
    background: var(--hairline-soft);
  }
  .item:focus-visible {
    box-shadow: inset 0 0 0 2px var(--ink);
  }
  .item[aria-disabled='true'] {
    color: var(--muted);
    cursor: not-allowed;
  }
  .item.danger:not([aria-disabled='true']) {
    color: var(--error-text);
  }
  .sep {
    height: 1px;
    margin: 6px 4px;
    background: var(--hairline);
  }
  kbd {
    font-size: 11px;
  }
  @media (pointer: coarse), (max-width: 899px) {
    .item {
      min-height: 44px;
    }
  }
</style>
