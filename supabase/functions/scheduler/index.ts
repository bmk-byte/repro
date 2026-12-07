// Runs scheduled jobs. Called only by pg_cron (through pg_net), never by the
// browser: it needs the shared secret SCHEDULER_SECRET, which lives in Vault
// and in this function's secrets, nowhere else. Deploy with JWT verification
// off (the caller has no user session):
//   npx --yes supabase@2 functions deploy scheduler --no-verify-jwt --project-ref <ref> --use-api
// See docs/scheduler.md.

import { createClient } from 'npm:@supabase/supabase-js@2';
import { runJob, secretsMatch, type Job } from '../_shared/scheduler.ts';

const SCHEDULER_SECRET = Deno.env.get('SCHEDULER_SECRET');

const admin = createClient(
  Deno.env.get('SUPABASE_URL')!,
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  { auth: { persistSession: false } }
);

// The job registry. Modules add their jobs here (Sawa Sawa adds the 48-hour
// case clock and the retention check in Phase 2).
const JOBS: Record<string, Job> = {
  // Proves the schedule, secret and run log work end to end.
  heartbeat: async ({ now }) => ({ at: now.toISOString() }),
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

Deno.serve(async (req) => {
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);
  if (!secretsMatch(req.headers.get('x-scheduler-secret'), SCHEDULER_SECRET)) {
    return json({ error: 'Forbidden' }, 403);
  }

  let body: { job?: unknown };
  try {
    body = await req.json();
  } catch {
    return json({ error: 'Invalid JSON body' }, 400);
  }

  const outcome = await runJob(body.job, JOBS, {
    async start(job) {
      const { data, error } = await admin.from('core_scheduler_runs').insert({ job }).select('id').single();
      if (error) throw new Error(error.message);
      return data.id as string;
    },
    async finish(runId, status, details) {
      const { error } = await admin
        .from('core_scheduler_runs')
        .update({ status, details, finished_at: new Date().toISOString() })
        .eq('id', runId);
      if (error) console.error('scheduler: could not record run result', error.message);
    },
  });

  if (outcome.status === 'unknown_job') return json({ error: 'Unknown job' }, 400);
  return json(outcome, outcome.status === 'failed' ? 500 : 200);
});
