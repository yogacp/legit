import { describe, expect, it } from 'vitest';
import { waitForJob } from '../src/lib/job.js';

const noWait = () => Promise.resolve();

describe('waitForJob', () => {
  it('polls until the job is no longer running and returns it', async () => {
    const answers = [{ status: 'running' }, { status: 'running' }, { status: 'done', kind: 'submodule-add' }];
    const seen = [];
    const job = await waitForJob({ syncJob: async () => answers.shift() }, { sleep: noWait, onTick: (j) => seen.push(j.status) });
    expect(job).toEqual({ status: 'done', kind: 'submodule-add' });
    expect(seen).toEqual(['running', 'running', 'done']);
  });

  it('hands a failure back as it is, and stops after the limit', async () => {
    expect(await waitForJob({ syncJob: async () => ({ status: 'failed', error: 'fatal: nope' }) }, { sleep: noWait })).toEqual({ status: 'failed', error: 'fatal: nope' });
    let calls = 0;
    const result = await waitForJob({ syncJob: async () => (calls += 1, { status: 'running' }) }, { sleep: noWait, limit: 4 });
    expect(result).toEqual({ status: 'running' });
    expect(calls).toBe(4);
  });

  it('passes a failing request on', async () => {
    await expect(waitForJob({ syncJob: async () => { throw new Error('offline'); } }, { sleep: noWait })).rejects.toThrow('offline');
  });
});
