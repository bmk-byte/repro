import { describe, it, expect } from 'vitest';
import { notify, type NotifyPorts, type Channel, type NotificationType } from '../../supabase/functions/_shared/notify';

function fakePorts(types: NotificationType[], emails: Record<string, string> = {}) {
  const claimed = new Set<string>();
  const inApp: Array<{ user_id: string; title: string }> = [];
  const emailsSent: Array<{ to: string; subject: string; html: string }> = [];
  const finished: Array<{ userId: string; channel: Channel; status: string }> = [];
  let failEmail = false;

  const ports: NotifyPorts = {
    getType: async (key) => types.find((t) => t.key === key) ?? null,
    claim: async (k, u, c) => {
      const id = `${k}|${u}|${c}`;
      if (claimed.has(id)) return false;
      claimed.add(id);
      return true;
    },
    finish: async (_k, userId, channel, status) => {
      finished.push({ userId, channel, status });
    },
    insertInApp: async (row) => {
      inApp.push(row);
    },
    getEmail: async (u) => emails[u] ?? null,
    sendEmail: async (to, subject, html) => {
      if (failEmail) throw new Error('Resend is down');
      emailsSent.push({ to, subject, html });
    },
  };
  return { ports, inApp, emailsSent, finished, setFailEmail: (v: boolean) => (failEmail = v) };
}

const TYPES: NotificationType[] = [
  { key: 'x.alert', module: 'sawasawa', channels: ['in_app', 'email'] },
  { key: 'x.sms', module: 'sawasawa', channels: ['sms'] },
];

const base = { type: 'x.alert', title: 'Case needs a response', body: 'No response for 24 hours.', link: '/sawasawa/cases/1', dedupeKey: 'case:1:rr24' };

describe('notify', () => {
  it('sends on every channel the type lists', async () => {
    const f = fakePorts(TYPES, { u1: 'u1@example.org' });
    const result = await notify(f.ports, { ...base, recipients: ['u1'] });
    expect(result).toEqual({ sent: 2, alreadySent: 0, skipped: 0, failed: 0 });
    expect(f.inApp).toHaveLength(1);
    expect(f.emailsSent).toHaveLength(1);
    expect(f.emailsSent[0].to).toBe('u1@example.org');
  });

  it('never sends twice for the same dedupe key, even when the job runs again', async () => {
    const f = fakePorts(TYPES, { u1: 'u1@example.org' });
    await notify(f.ports, { ...base, recipients: ['u1'] });
    const again = await notify(f.ports, { ...base, recipients: ['u1', 'u1'] });
    expect(again).toEqual({ sent: 0, alreadySent: 2, skipped: 0, failed: 0 });
    expect(f.inApp).toHaveLength(1);
    expect(f.emailsSent).toHaveLength(1);
  });

  it('sends again for a different key (e.g. the 36-hour alert after the 24-hour one)', async () => {
    const f = fakePorts(TYPES, { u1: 'u1@example.org' });
    await notify(f.ports, { ...base, recipients: ['u1'] });
    await notify(f.ports, { ...base, dedupeKey: 'case:1:rr36', recipients: ['u1'] });
    expect(f.inApp).toHaveLength(2);
  });

  it('records a failed email without stopping the other channels or recipients', async () => {
    const f = fakePorts(TYPES, { u1: 'u1@example.org', u2: 'u2@example.org' });
    f.setFailEmail(true);
    const result = await notify(f.ports, { ...base, recipients: ['u1', 'u2'] });
    expect(result).toEqual({ sent: 2, alreadySent: 0, skipped: 0, failed: 2 });
    expect(f.finished.filter((d) => d.status === 'failed')).toHaveLength(2);
  });

  it('skips email for users with no address, and SMS while no provider is set', async () => {
    const f = fakePorts(TYPES);
    expect(await notify(f.ports, { ...base, recipients: ['u1'] })).toEqual({ sent: 1, alreadySent: 0, skipped: 1, failed: 0 });
    expect(await notify(f.ports, { ...base, type: 'x.sms', recipients: ['u1'] })).toEqual({ sent: 0, alreadySent: 0, skipped: 1, failed: 0 });
  });

  it('escapes text in emails', async () => {
    const f = fakePorts(TYPES, { u1: 'u1@example.org' });
    await notify(f.ports, { ...base, body: '<script>x</script>', recipients: ['u1'] });
    expect(f.emailsSent[0].html).not.toContain('<script>');
  });

  it('rejects unknown types, missing keys and links that leave the app', async () => {
    const f = fakePorts(TYPES);
    await expect(notify(f.ports, { ...base, type: 'nope', recipients: ['u1'] })).rejects.toThrow(/unknown/);
    await expect(notify(f.ports, { ...base, dedupeKey: '', recipients: ['u1'] })).rejects.toThrow(/dedupeKey/);
    await expect(notify(f.ports, { ...base, link: 'https://evil.example', recipients: ['u1'] })).rejects.toThrow(/link/);
    await expect(notify(f.ports, { ...base, link: '//evil.example', recipients: ['u1'] })).rejects.toThrow(/link/);
  });
});
