// Scheduled jobs: the parts that don't depend on Deno, so Vitest can test them
// (src/test/scheduler.test.ts). The Edge Function `scheduler` wires them up.
//
// pg_cron calls the function every few minutes with { job: '<name>' } and the
// shared secret SCHEDULER_SECRET in the x-scheduler-secret header (see
// docs/scheduler.md). Each run is recorded in core_scheduler_runs.

export interface JobContext {
  /** The time the run started. Jobs use this, not Date.now(), so tests can fix the clock. */
  now: Date;
}

export type Job = (ctx: JobContext) => Promise<Record<string, unknown>>;

export interface RunRecorder {
  start(job: string): Promise<string>;
  finish(runId: string, status: 'succeeded' | 'failed', details: Record<string, unknown>): Promise<void>;
}

/** Compares secrets in time that doesn't depend on where they differ. */
export function secretsMatch(given: string | null, expected: string | undefined): boolean {
  if (!given || !expected || expected.length < 32) return false;
  const a = new TextEncoder().encode(given);
  const b = new TextEncoder().encode(expected);
  let diff = a.length ^ b.length;
  for (let i = 0; i < b.length; i++) diff |= (a[i] ?? 0) ^ b[i];
  return diff === 0;
}

export type RunOutcome =
  | { status: 'succeeded'; runId: string; details: Record<string, unknown> }
  | { status: 'failed'; runId: string; error: string }
  | { status: 'unknown_job' };

export async function runJob(
  name: unknown,
  jobs: Record<string, Job>,
  recorder: RunRecorder,
  now: Date = new Date()
): Promise<RunOutcome> {
  if (typeof name !== 'string' || !Object.prototype.hasOwnProperty.call(jobs, name)) {
    return { status: 'unknown_job' };
  }
  const runId = await recorder.start(name);
  try {
    const details = await jobs[name]({ now });
    await recorder.finish(runId, 'succeeded', details);
    return { status: 'succeeded', runId, details };
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    await recorder.finish(runId, 'failed', { error });
    return { status: 'failed', runId, error };
  }
}
