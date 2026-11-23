<script>
  // Offered after a network job failed on authentication while a connected account matches its host; the person decides
  let { job, write = false, busy = false, onretry } = $props();

  const AUTH_FAILURE = /could not read (Username|Password)|terminal prompts disabled|Authentication failed|HTTP Basic: Access denied|returned error: 40[13]/i;
  const offered = $derived(job?.status === 'failed' && Boolean(job.accountHost) && !job.viaAccount && AUTH_FAILURE.test(job.error ?? ''));
</script>

{#if offered}
  <div class="retry">
    {#if write}
      <p class="note">Pushing needs a token with write access (GitLab: write_repository; GitHub: repo, or write access to Contents).</p>
    {/if}
    <button class="btn small" type="button" disabled={busy} onclick={onretry}>Retry with your {job.accountHost} account</button>
  </div>
{/if}

<style>
  .retry {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px 12px;
    margin-top: 8px;
  }
  .note {
    flex: 1 1 100%;
    margin: 0;
    color: var(--body);
    font-size: 13px;
  }
  .btn.small {
    height: 30px;
    padding: 0 12px;
    font-size: 13px;
  }
  @media (max-width: 899px) {
    .btn.small {
      height: 44px;
    }
  }
</style>
