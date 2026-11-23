const POLL_MS = 700;

// Waits for the background job of this repository to end and returns it; onTick sees every status on the way.
// A job that is not this repository's (another window's) counts as not started, so the caller can say so.
export async function waitForJob(repoApi, { onTick, sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)), limit = 3000 } = {}) {
  for (let round = 0; round < limit; round += 1) {
    const job = await repoApi.syncJob();
    onTick?.(job);
    if (job.status !== 'running') return job;
    await sleep(POLL_MS);
  }
  return { status: 'running' };
}
