// @vitest-environment node
import { describe, it, expect, vi } from 'vitest';
import { runRapidResponse, runRetention, type RapidResponseAlert } from '../../supabase/functions/_shared/ssc/jobs.ts';
import { notify, type NotifyPorts, type NotifyRequest, type Channel } from '../../supabase/functions/_shared/notify.ts';

const NOW = new Date('2026-12-08T12:00:00Z');

const alert = (stage: RapidResponseAlert['stage'], recipients = ['ssc-1']): RapidResponseAlert => ({
  case_id: `case-${stage}`, case_number: `SSC-2026-0000${stage[0]}`, organisation_id: 'org-a', stage, recipients,
});

/** In-memory notify ports with real dedupe, so double runs can be checked. */
function memoryNotify() {
  const claimed = new Set<string>();
  const inApp: { user_id: string; title: string; type: string }[] = [];
  const emails: { to: string; subject: string; html: string }[] = [];
  const ports: NotifyPorts = {
    getType: async (key) => ({ key, module: 'sawasawa', channels: ['in_app', 'email'] as Channel[] }),
    claim: async (k, u, c) => {
      const id = `${k}|${u}|${c}`;
      if (claimed.has(id)) return false;
      claimed.add(id);
      return true;
    },
    finish: async () => {},
    insertInApp: async (row) => { inApp.push(row); },
    getEmail: async (u) => `${u}@example.org`,
    sendEmail: async (to, subject, html) => { emails.push({ to, subject, html }); },
  };
  return { ports, inApp, emails };
}

describe('ssc-rapid-response job', () => {
  it('sends one alert per case and stage, by in-app and email, even when run twice', async () => {
    const m = memoryNotify();
    const alerts = [alert('24h'), alert('36h', ['ssc-1', 'sup-1']), alert('48h', ['ssc-1', 'sup-1'])];
    const ports = { scan: vi.fn(async () => alerts), notify: (r: NotifyRequest) => notify(m.ports, r) };

    const first = await runRapidResponse(ports, NOW);
    expect(first).toMatchObject({ alerts: 3, sent: 10, alreadySent: 0, errors: 0 });
    const second = await runRapidResponse(ports, NOW);
    expect(second).toMatchObject({ sent: 0, alreadySent: 10 });

    expect(ports.scan).toHaveBeenCalledWith(NOW);
    expect(m.inApp.map((n) => `${n.type}>${n.user_id}`).sort()).toEqual([
      'sawasawa.case_rr_24h>ssc-1',
      'sawasawa.case_rr_36h>ssc-1', 'sawasawa.case_rr_36h>sup-1',
      'sawasawa.case_rr_breached>ssc-1', 'sawasawa.case_rr_breached>sup-1',
    ]);
    expect(m.emails).toHaveLength(5);
  });

  it('names the case by number only', async () => {
    const requests: NotifyRequest[] = [];
    await runRapidResponse({ scan: async () => [alert('24h')], notify: async (r) => { requests.push(r); return { sent: 1, alreadySent: 0, skipped: 0, failed: 0 }; } }, NOW);
    expect(requests[0]).toMatchObject({
      type: 'sawasawa.case_rr_24h',
      title: 'Case SSC-2026-00002: 24 hours without a first response',
      link: '/sawasawa/cases/case-24h',
      dedupeKey: 'case:case-24h:rr24',
    });
  });

  it('keeps going when one alert fails', async () => {
    let n = 0;
    const out = await runRapidResponse({
      scan: async () => [alert('24h'), alert('36h')],
      notify: async () => {
        n += 1;
        if (n === 1) throw new Error('boom');
        return { sent: 1, alreadySent: 0, skipped: 0, failed: 0 };
      },
    }, NOW);
    expect(out).toMatchObject({ alerts: 2, sent: 1, errors: 1 });
  });
});

describe('ssc-retention job', () => {
  it('reports the recalculated counts', async () => {
    const recalculate = vi.fn(async () => ({ active_count: 12, inactive_count: 3 }));
    expect(await runRetention({ recalculate }, NOW)).toEqual({ active: 12, inactive: 3 });
    expect(recalculate).toHaveBeenCalledWith(NOW);
  });
});
