<script>
  import { tick } from 'svelte';
  import Icon from './Icon.svelte';
  import { repoLabel } from './lib/tabs.js';

  let { tabs, active, rootName, onactivate, onclose, onnew, onnewwindow } = $props();

  let strip = $state();
  let focused = $state(-1);

  const label = (repo) => repoLabel(repo, rootName);
  const activeIndex = $derived(tabs.findIndex((t) => t.repo === active));
  // Roving tabindex: the active tab (or the first one) is the single tab stop
  const stop = $derived(focused >= 0 && focused < tabs.length ? focused : Math.max(activeIndex, 0));

  $effect(() => {
    if (activeIndex < 0) return;
    strip?.querySelector(`#repo-tab-${activeIndex}`)?.closest('.tab')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  });

  async function focusTab(index) {
    if (tabs.length === 0) return;
    focused = (index + tabs.length) % tabs.length;
    await tick();
    const element = strip?.querySelector(`#repo-tab-${focused}`);
    element?.focus();
    element?.closest('.tab')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  function onkeydown(event, index) {
    if (event.key === 'ArrowRight') focusTab(index + 1);
    else if (event.key === 'ArrowLeft') focusTab(index - 1);
    else if (event.key === 'Home') focusTab(0);
    else if (event.key === 'End') focusTab(tabs.length - 1);
    else if (event.key === 'Enter' || event.key === ' ') onactivate(tabs[index].repo);
    else if (event.key === 'Delete' || event.key === 'Backspace') {
      onclose(tabs[index].repo);
      focusTab(Math.min(index, tabs.length - 2));
    } else return;
    event.preventDefault();
    event.stopPropagation();
  }

  function onauxclick(event, repo) {
    if (event.button !== 1) return;
    event.preventDefault();
    onclose(repo);
  }
</script>

<div class="tabbar">
  <div class="strip" role="tablist" aria-label="Open repositories" bind:this={strip}>
    {#each tabs as tab, i (tab.repo)}
      {@const isActive = tab.repo === active}
      <div class="tab" class:active={isActive}>
        <button
          id="repo-tab-{i}"
          class="tab-main"
          type="button"
          role="tab"
          aria-selected={isActive}
          aria-keyshortcuts={i < 9 ? `Shift+${i + 1}` : undefined}
          tabindex={i === stop ? 0 : -1}
          title={i < 9 ? `${label(tab.repo)} (Shift ${i + 1})` : label(tab.repo)}
          onclick={() => onactivate(tab.repo)}
          onkeydown={(e) => onkeydown(e, i)}
          onfocus={() => (focused = i)}
          onauxclick={(e) => onauxclick(e, tab.repo)}
        >
          <span class="number" aria-hidden="true">{i + 1}</span>
          <span class="name">{label(tab.repo)}</span>
        </button>
        <button class="close" type="button" tabindex="-1" aria-label="Close {label(tab.repo)}" title="Close tab (Delete)" onclick={() => onclose(tab.repo)}>
          <Icon name="x" size={14} />
        </button>
      </div>
    {/each}
  </div>
  <div class="tools">
    <button class="tool" type="button" onclick={onnew} aria-label="Open a repository in a new tab" aria-keyshortcuts="o" title="New tab (o)">
      <Icon name="plus" size={18} />
    </button>
    <button class="tool" type="button" onclick={onnewwindow} aria-label="Open a repository in a new window" title="New window">
      <Icon name="app-window" size={18} />
    </button>
  </div>
</div>

<style>
  .tabbar {
    display: flex;
    min-width: 0;
    border-bottom: 1px solid var(--hairline);
    background: var(--canvas-soft);
  }
  .strip {
    display: flex;
    flex: 0 1 auto;
    min-width: 0;
    overflow-x: auto;
    overscroll-behavior-x: contain;
    scrollbar-width: thin;
  }
  .tab {
    position: relative;
    display: flex;
    flex: none;
    align-items: center;
    width: 200px;
    border-right: 1px solid var(--hairline);
    color: var(--body);
    transition: background-color var(--ease);
  }
  .tab:hover {
    background: var(--hairline-soft);
  }
  .tab.active {
    background: var(--canvas);
    color: var(--ink);
    box-shadow: inset 0 2px 0 var(--brand);
  }
  .tab-main {
    display: flex;
    flex: 1;
    align-items: center;
    gap: 10px;
    min-width: 0;
    height: 40px;
    padding: 0 4px 0 14px;
    border: 0;
    background: transparent;
    color: inherit;
    font: inherit;
    text-align: left;
    cursor: pointer;
  }
  .tab-main:focus-visible {
    outline-offset: -2px;
  }
  .number {
    flex: none;
    color: var(--muted);
    font: 500 12px var(--mono);
    font-variant-numeric: tabular-nums;
  }
  .name {
    min-width: 0;
    overflow: hidden;
    font: 400 13px var(--mono);
    font-variant-ligatures: none;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .close {
    display: inline-flex;
    flex: none;
    align-items: center;
    justify-content: center;
    width: 24px;
    height: 24px;
    margin-right: 6px;
    border: 0;
    border-radius: var(--r-xs);
    background: transparent;
    color: var(--muted);
    cursor: pointer;
    opacity: 0;
    transition: opacity var(--ease);
  }
  .tab:hover .close,
  .tab.active .close,
  .tab:focus-within .close {
    opacity: 1;
  }
  .close:hover {
    background: var(--hairline);
    color: var(--ink);
  }
  .tools {
    display: flex;
    flex: none;
  }
  .tool {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 44px;
    height: 40px;
    border: 0;
    border-right: 1px solid var(--hairline);
    background: transparent;
    color: var(--body);
    cursor: pointer;
    transition: background-color var(--ease);
  }
  .tool:hover {
    background: var(--hairline-soft);
    color: var(--ink);
  }
  .tool:focus-visible {
    outline-offset: -2px;
  }

  @media (pointer: coarse), (max-width: 899px) {
    .tab {
      width: 168px;
    }
    .tab-main,
    .tool {
      height: 44px;
    }
    .close {
      width: 32px;
      height: 32px;
      opacity: 1;
    }
  }
</style>
