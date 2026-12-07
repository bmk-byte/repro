import { describe, it, expect } from 'vitest';
import { runJob, secretsMatch, type RunRecorder } from '../../supabase/functions/_shared/scheduler';

function recorder() {
  const runs: Array<{ id: string; job: string; status?: string; details?: Record<string, unknown> }> = [];
  const r: RunRecorder = {
    start: async (job) => {
      const id = `run-${runs.length + 1}`;
      runs.push({ id, job });
      return id;
    },
    finish: async (id, status, details) => {
      Object.assign(runs.find((x) => x.id === id)!, { status, details });
    },
  };
  return { r, runs };
}

const SECRET = 'a'.repeat(40);

describe('scheduler secret', () => {
  it('accepts only the exact secret', () => {
    expect(secretsMatch(SECRET, SECRET)).toBe(true);
    expect(secretsMatch(SECRET.slice(1), SECRET)).toBe(false);
    expect(secretsMatch(`${SECRET}b`, SECRET)).toBe(false);
    expect(secretsMatch(null, SECRET)).toBe(false);
  });

  it('refuses everything when the secret is missing or too short to be safe', () => {
    expect(secretsMatch('', undefined)).toBe(false);
    expect(secretsMatch('short', 'short')).toBe(false);
  });
});

describe('runJob', () => {
  const now = new Date('2026-12-07T10:00:00Z');

  it('runs a known job with the fixed clock and records success', async () => {
    const { r, runs } = recorder();
    const outcome = await runJob('tick', { tick: async ({ now: n }) => ({ at: n.toISOString() }) }, r, now);
    expect(outcome).toEqual({ status: 'succeeded', runId: 'run-1', details: { at: '2026-12-07T10:00:00.000Z' } });
    expect(runs[0]).toMatchObject({ job: 'tick', status: 'succeeded' });
  });

  it('records failures', async () => {
    const { r, runs } = recorder();
    const outcome = await runJob('boom', { boom: async () => { throw new Error('db down'); } }, r, now);
    expect(outcome).toEqual({ status: 'failed', runId: 'run-1', error: 'db down' });
    expect(runs[0]).toMatchObject({ status: 'failed', details: { error: 'db down' } });
  });

  it('refuses unknown jobs, including inherited object keys, without recording a run', async () => {
    const { r, runs } = recorder();
    expect(await runJob('nope', {}, r)).toEqual({ status: 'unknown_job' });
    expect(await runJob('toString', {}, r)).toEqual({ status: 'unknown_job' });
    expect(await runJob(42, {}, r)).toEqual({ status: 'unknown_job' });
    expect(runs).toHaveLength(0);
  });
});
