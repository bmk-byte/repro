// Runs scheduled jobs. Called only by pg_cron (through pg_net), never by the
// browser: it needs the shared secret SCHEDULER_SECRET, which lives in Vault
// and in this function's secrets, nowhere else. Deploy with JWT verification
// off (the caller has no user session):
//   npx --yes supabase@2 functions deploy scheduler --no-verify-jwt --project-ref <ref> --use-api
// See docs/scheduler.md.

import { createClient } from 'npm:@supabase/supabase-js@2';
import { runJob, secretsMatch, type Job } from '../_shared/scheduler.ts';
import { createSupabaseNotifyPorts, notify } from '../_shared/notify.ts';
import { createSmsProvider, type SmsProvider } from '../_shared/sms.ts';
import { runRapidResponse, runRetention, type RapidResponseAlert } from '../_shared/ssc/jobs.ts';

const SCHEDULER_SECRET = Deno.env.get('SCHEDULER_SECRET');

const admin = createClient(
  Deno.env.get('SUPABASE_URL')!,
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  { auth: { persistSession: false } }
);

const RESEND_API_KEY = Deno.env.get('RESEND_API_KEY');
const EMAIL_FROM = Deno.env.get('EMAIL_FROM') ?? 'onboarding@resend.dev';

async function sendEmail(to: string, subject: string, html: string) {
  if (!RESEND_API_KEY) throw new Error('RESEND_API_KEY is not configured');
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${RESEND_API_KEY}` },
    body: JSON.stringify({ from: EMAIL_FROM, to, subject, html }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`Resend returned ${res.status}`);
}
// SMS stays off unless SMS_PROVIDER is set (see _shared/sms.ts). A half-set
// configuration turns SMS off and says so in the logs; email and in-app
// notifications carry on.
let sms: SmsProvider | null = null;
try {
  sms = createSmsProvider((name) => Deno.env.get(name), fetch);
} catch (err) {
  console.error('scheduler: SMS disabled:', err instanceof Error ? err.message : err);
}
const notifyPorts = createSupabaseNotifyPorts(admin, sendEmail, sms);

// The job registry. Modules add their jobs here.
const JOBS: Record<string, Job> = {
  // Proves the schedule, secret and run log work end to end.
  heartbeat: async ({ now }) => ({ at: now.toISOString() }),

  // Sawa Sawa: the 48-hour case clock. Every 15 minutes.
  'ssc-rapid-response': ({ now }) =>
    runRapidResponse({
      async scan(at) {
        const { data, error } = await admin.rpc('ssc_rapid_response_scan', { p_now: at.toISOString() });
        if (error) throw new Error(error.message);
        return (data ?? []) as RapidResponseAlert[];
      },
      notify: (req) => notify(notifyPorts, req),
    }, now),

  // Sawa Sawa: who counts as an active SSC. Nightly.
  'ssc-retention': ({ now }) =>
    runRetention({
      async recalculate(at) {
        const { data, error } = await admin.rpc('ssc_recalculate_retention', { p_now: at.toISOString() });
        if (error) throw new Error(error.message);
        return ((data ?? []) as { active_count: number; inactive_count: number }[])[0] ?? { active_count: 0, inactive_count: 0 };
      },
    }, now),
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
