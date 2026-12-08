// Notification service for Edge Functions and scheduled jobs.
//
//   await notify(createSupabaseNotifyPorts(adminClient, sendEmail), {
//     type: 'sawasawa.case_rr_24h',
//     recipients: [userId],
//     title: 'Case needs a first response',
//     body: 'A case you handle has had no first response for 24 hours.',
//     link: `/sawasawa/cases/${caseId}`,
//     dedupeKey: `case:${caseId}:rr24`,
//   });
//
// Each notification type lists its channels (core_notification_types). For
// every recipient and channel, a delivery slot keyed by (dedupeKey, user,
// channel) is claimed first; if it was already claimed, nothing is sent. So a
// job that runs twice, or overlaps itself, never notifies anyone twice.
//
// Titles and bodies must never contain survivor-identifying details: they
// are stored in core_notifications and may go out by email or SMS.
//
// Pure TypeScript with no Deno APIs, so Vitest can test it
// (src/test/notify.test.ts).

import { renderEmail, validateEmailContent } from './emailTemplate.ts';
import { normaliseMsisdn, smsText, type SmsProvider } from './sms.ts';

export type Channel = 'in_app' | 'email' | 'sms';

export interface NotificationType {
  key: string;
  module: string;
  channels: Channel[];
}

export interface NotifyRequest {
  type: string;
  recipients: string[];
  title: string;
  body?: string;
  link?: string;
  payload?: Record<string, unknown>;
  dedupeKey: string;
}

export type DeliveryStatus = 'sent' | 'failed' | 'skipped';

/** What notify() needs from the outside world; swapped for fakes in tests. */
export interface NotifyPorts {
  getType(key: string): Promise<NotificationType | null>;
  claim(dedupeKey: string, userId: string, channel: Channel): Promise<boolean>;
  finish(dedupeKey: string, userId: string, channel: Channel, status: DeliveryStatus, error?: string): Promise<void>;
  insertInApp(row: {
    user_id: string; module: string; type: string; title: string;
    body: string | null; link: string | null; payload: Record<string, unknown>;
  }): Promise<void>;
  getEmail(userId: string): Promise<string | null>;
  sendEmail(to: string, subject: string, html: string): Promise<void>;
  /**
   * Absent while SMS is off (no provider configured): SMS is then recorded
   * as skipped. Returns 'skipped' when the user has no usable phone number.
   */
  sendSms?(userId: string, text: string): Promise<void | 'skipped'>;
}

export interface NotifyResult {
  sent: number;
  alreadySent: number;
  skipped: number;
  failed: number;
}

export async function notify(ports: NotifyPorts, req: NotifyRequest): Promise<NotifyResult> {
  if (!req.dedupeKey) throw new Error('notify: dedupeKey is required');
  if (req.link && (!req.link.startsWith('/') || req.link.startsWith('//'))) {
    throw new Error('notify: link must be a path inside the app');
  }
  const invalid = validateEmailContent({ subject: req.title, heading: req.title, body: req.body ?? '' });
  if (invalid) throw new Error(`notify: ${invalid}`);

  const type = await ports.getType(req.type);
  if (!type) throw new Error(`notify: unknown notification type ${req.type}`);

  const result: NotifyResult = { sent: 0, alreadySent: 0, skipped: 0, failed: 0 };
  const recipients = [...new Set(req.recipients)];

  for (const userId of recipients) {
    for (const channel of type.channels) {
      if (!(await ports.claim(req.dedupeKey, userId, channel))) {
        result.alreadySent++;
        continue;
      }
      let status: DeliveryStatus = 'sent';
      let error: string | undefined;
      try {
        status = await deliver(ports, type, req, userId, channel);
      } catch (err) {
        status = 'failed';
        error = err instanceof Error ? err.message : String(err);
      }
      await ports.finish(req.dedupeKey, userId, channel, status, error);
      result[status === 'sent' ? 'sent' : status === 'failed' ? 'failed' : 'skipped']++;
    }
  }
  return result;
}

async function deliver(
  ports: NotifyPorts,
  type: NotificationType,
  req: NotifyRequest,
  userId: string,
  channel: Channel
): Promise<DeliveryStatus> {
  if (channel === 'in_app') {
    await ports.insertInApp({
      user_id: userId,
      module: type.module,
      type: type.key,
      title: req.title,
      body: req.body ?? null,
      link: req.link ?? null,
      payload: req.payload ?? {},
    });
    return 'sent';
  }
  if (channel === 'email') {
    const to = await ports.getEmail(userId);
    if (!to) return 'skipped';
    await ports.sendEmail(to, req.title, renderEmail({ heading: req.title, body: req.body ?? '' }));
    return 'sent';
  }
  if (!ports.sendSms) return 'skipped';
  const outcome = await ports.sendSms(userId, req.body ? `${req.title}: ${req.body}` : req.title);
  return outcome === 'skipped' ? 'skipped' : 'sent';
}

/** The parts of a supabase-js client notify needs (kept structural so this file has no imports from npm). */
interface MinimalClient {
  from(table: string): any; // eslint-disable-line @typescript-eslint/no-explicit-any
  rpc(fn: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: { message: string } | null }>;
}

/**
 * Ports backed by a service-role client. Only for use inside Edge Functions.
 * Pass an SMS provider (see sms.ts) to turn the 'sms' channel on.
 */
export function createSupabaseNotifyPorts(
  admin: MinimalClient,
  sendEmail: (to: string, subject: string, html: string) => Promise<void>,
  sms: SmsProvider | null = null
): NotifyPorts {
  const check = (error: { message: string } | null) => {
    if (error) throw new Error(error.message);
  };
  return {
    async getType(key) {
      const { data, error } = await admin.from('core_notification_types').select('key, module, channels').eq('key', key).maybeSingle();
      check(error);
      return data as NotificationType | null;
    },
    async claim(dedupeKey, userId, channel) {
      const { data, error } = await admin.rpc('core_claim_delivery', { p_dedupe_key: dedupeKey, p_user_id: userId, p_channel: channel });
      check(error);
      return data === true;
    },
    async finish(dedupeKey, userId, channel, status, err) {
      const { error } = await admin.rpc('core_finish_delivery', {
        p_dedupe_key: dedupeKey, p_user_id: userId, p_channel: channel, p_status: status, p_error: err ?? null,
      });
      check(error);
    },
    async insertInApp(row) {
      const { error } = await admin.from('core_notifications').insert(row);
      check(error);
    },
    async getEmail(userId) {
      const { data, error } = await admin.from('profiles').select('email').eq('id', userId).maybeSingle();
      check(error);
      return (data as { email?: string } | null)?.email ?? null;
    },
    sendEmail,
    sendSms: sms
      ? async (userId, text) => {
          const { data, error } = await admin.from('profiles').select('phone_number').eq('id', userId).maybeSingle();
          check(error);
          const to = normaliseMsisdn((data as { phone_number?: string | null } | null)?.phone_number);
          if (!to) return 'skipped';
          await sms.send(to, smsText(text));
        }
      : undefined,
  };
}
