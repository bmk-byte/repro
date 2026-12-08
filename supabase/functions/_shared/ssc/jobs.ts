// Sawa Sawa scheduled jobs, without Deno (tested by src/test/sscJobs.test.ts).
// The Edge Function `scheduler` registers them:
//   ssc-rapid-response  every 15 minutes: the 48-hour case clock (brief §2.3)
//   ssc-retention       nightly: who counts as active (brief §2.2)

import type { NotifyRequest, NotifyResult } from '../notify.ts';

export interface RapidResponseAlert {
  case_id: string;
  case_number: string;
  organisation_id: string;
  stage: '24h' | '36h' | '48h';
  recipients: string[];
}

export interface RapidResponsePorts {
  /** Service role: ssc_rapid_response_scan(now). Marks 48h breaches as it goes. */
  scan(now: Date): Promise<RapidResponseAlert[]>;
  notify(req: NotifyRequest): Promise<NotifyResult>;
}

// Case numbers only: never survivor details (these go out by email).
const MESSAGES: Record<RapidResponseAlert['stage'], { type: string; title: (n: string) => string; body: string }> = {
  '24h': {
    type: 'sawasawa.case_rr_24h',
    title: (n) => `Case ${n}: 24 hours without a first response`,
    body: 'Record the legal advice, referral or intervention given, or act within the next 24 hours.',
  },
  '36h': {
    type: 'sawasawa.case_rr_36h',
    title: (n) => `Case ${n}: 12 hours left for a first response`,
    body: 'This case has had no first response for 36 hours. The handling SSC and their supervisor are notified.',
  },
  '48h': {
    type: 'sawasawa.case_rr_breached',
    title: (n) => `Case ${n}: 48-hour response missed`,
    body: 'No first response was recorded within 48 hours. The case is marked as a breach.',
  },
};

export async function runRapidResponse(ports: RapidResponsePorts, now: Date): Promise<Record<string, unknown>> {
  const alerts = await ports.scan(now);
  const totals = { alerts: alerts.length, sent: 0, alreadySent: 0, failed: 0, errors: 0 };
  for (const alert of alerts) {
    if (alert.recipients.length === 0) continue;
    const m = MESSAGES[alert.stage];
    try {
      const r = await ports.notify({
        type: m.type,
        recipients: alert.recipients,
        title: m.title(alert.case_number),
        body: m.body,
        link: `/sawasawa/cases/${alert.case_id}`,
        // One alert per case and stage, however often the job runs.
        dedupeKey: `case:${alert.case_id}:rr${alert.stage.replace('h', '')}`,
        payload: { case_id: alert.case_id, stage: alert.stage },
      });
      totals.sent += r.sent;
      totals.alreadySent += r.alreadySent;
      totals.failed += r.failed;
    } catch (err) {
      // One bad alert must not stop the others; the run records the count.
      totals.errors += 1;
      console.error('ssc-rapid-response: alert failed', alert.case_id, err instanceof Error ? err.message : err);
    }
  }
  return totals;
}

export interface RetentionPorts {
  /** Service role: ssc_recalculate_retention(now). */
  recalculate(now: Date): Promise<{ active_count: number; inactive_count: number }>;
}

export async function runRetention(ports: RetentionPorts, now: Date): Promise<Record<string, unknown>> {
  const r = await ports.recalculate(now);
  return { active: r.active_count, inactive: r.inactive_count };
}
