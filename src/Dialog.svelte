<script>
  let { title, onclose, wide = false, xl = false, oncancel, children } = $props();

  let element;

  $effect(() => {
    element.showModal();
    return () => {
      if (element?.open) element.close();
    };
  });
</script>

<dialog bind:this={element} class:wide class:xl {onclose} {oncancel} aria-labelledby="dialog-title">
  <h2 id="dialog-title">{title}</h2>
  {@render children()}
</dialog>

<style>
  dialog {
    width: min(480px, calc(100vw - 32px));
    max-height: calc(100dvh - 48px);
    overflow: auto;
    padding: 24px;
    border: 1px solid var(--hairline-strong);
    border-radius: var(--r-lg);
    background: var(--card);
    color: var(--body);
  }
  dialog.wide {
    width: min(680px, calc(100vw - 32px));
  }
  dialog.xl {
    width: min(920px, calc(100vw - 32px));
  }
  dialog::backdrop {
    background: rgb(20 19 15 / 0.55);
  }
  h2 {
    margin-bottom: 16px;
    color: var(--ink);
    font-size: 18px;
    font-weight: 600;
    line-height: 1.4;
  }
</style>
