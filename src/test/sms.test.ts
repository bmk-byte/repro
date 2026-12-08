import { describe, it, expect, vi } from 'vitest';
import {
  createSmsProvider, normaliseMsisdn, smsText, SmsConfigError, SMS_MAX_LENGTH,
} from '../../supabase/functions/_shared/sms';
import { createSupabaseNotifyPorts, notify } from '../../supabase/functions/_shared/notify';

const env = (vars: Record<string, string>) => (name: string) => vars[name];

describe('normaliseMsisdn', () => {
  it.each([
    ['0772 123 456', '+256772123456'],
    ['+256-772-123456', '+256772123456'],
    ['00256772123456', '+256772123456'],
    ['256772123456', '+256772123456'],
    ['(0)772123456', '+256772123456'],
    ['0881234567', '+256881234567'],
  ])('%s -> %s', (raw, expected) => {
    expect(normaliseMsisdn(raw)).toBe(expected);
  });

  it('uses another country code when told to', () => {
    expect(normaliseMsisdn('0991234567', '265')).toBe('+265991234567');
  });

  it('refuses things that are not phone numbers', () => {
    for (const raw of [null, undefined, '', 'call me', '+0123', '12345', '+1234567890123456']) {
      expect(normaliseMsisdn(raw as string | null)).toBeNull();
    }
  });
});

describe('smsText', () => {
  it('flattens control characters and caps the length at two segments', () => {
    expect(smsText('Case needs a response:\n\tcheck the app')).toBe('Case needs a response: check the app');
    const long = smsText('x'.repeat(1000));
    expect(long).toHaveLength(SMS_MAX_LENGTH);
    expect(long.endsWith('…')).toBe(true);
  });
});

describe('createSmsProvider', () => {
  it('is off when no provider is set', () => {
    expect(createSmsProvider(env({}), vi.fn())).toBeNull();
    expect(createSmsProvider(env({ SMS_PROVIDER: 'none' }), vi.fn())).toBeNull();
  });

  it('refuses a half-set or unknown configuration rather than guessing', () => {
    expect(() => createSmsProvider(env({ SMS_PROVIDER: 'africastalking', AT_USERNAME: 'afya' }), vi.fn())).toThrow(SmsConfigError);
    expect(() => createSmsProvider(env({ SMS_PROVIDER: 'carrier-pigeon' }), vi.fn())).toThrow(/Unknown SMS_PROVIDER/);
  });

  it("sends through Africa's Talking and treats a refused recipient as a failure", async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ SMSMessageData: { Recipients: [{ status: 'Success', statusCode: 101 }] } })));
    const sms = createSmsProvider(env({ SMS_PROVIDER: 'africastalking', AT_USERNAME: 'sandbox', AT_API_KEY: 'k', SMS_SENDER_ID: 'AFYA' }), fetchImpl)!;
    await sms.send('+256772123456', 'hello');
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://api.sandbox.africastalking.com/version1/messaging');
    const body = new URLSearchParams(init.body as string);
    expect(Object.fromEntries(body)).toEqual({ username: 'sandbox', to: '+256772123456', message: 'hello', from: 'AFYA' });
    expect((init.headers as Record<string, string>).apiKey).toBe('k');

    fetchImpl.mockResolvedValueOnce(new Response(JSON.stringify({ SMSMessageData: { Recipients: [{ status: 'InvalidPhoneNumber', statusCode: 403 }] } })));
    await expect(sms.send('+256772123456', 'hello')).rejects.toThrow(/InvalidPhoneNumber/);
    fetchImpl.mockResolvedValueOnce(new Response('down', { status: 500 }));
    await expect(sms.send('+256772123456', 'hello')).rejects.toThrow(/500/);
  });
});

describe('notify over SMS', () => {
  function fakeAdmin(phone: string | null) {
    const claimed = new Set<string>();
    const finished: { channel: string; status: string }[] = [];
    const admin = {
      from(table: string) {
        const q = {
          select: () => q,
          eq: () => q,
          maybeSingle: async () => {
            if (table === 'core_notification_types') return { data: { key: 'x.sms', module: 'sawasawa', channels: ['sms'] }, error: null };
            if (table === 'profiles') return { data: { phone_number: phone }, error: null };
            return { data: null, error: null };
          },
          insert: async () => ({ error: null }),
        };
        return q;
      },
      async rpc(fn: string, args: Record<string, unknown>) {
        if (fn === 'core_claim_delivery') {
          const id = `${args.p_dedupe_key}|${args.p_user_id}|${args.p_channel}`;
          const fresh = !claimed.has(id);
          claimed.add(id);
          return { data: fresh, error: null };
        }
        finished.push({ channel: String(args.p_channel), status: String(args.p_status) });
        return { data: null, error: null };
      },
    };
    return { admin, finished };
  }
  const req = { type: 'x.sms', recipients: ['u1'], title: 'Case needs a response', body: 'Open the app.', dedupeKey: 'case:1:rr24' };

  it('is skipped while SMS is off', async () => {
    const { admin, finished } = fakeAdmin('0772123456');
    const result = await notify(createSupabaseNotifyPorts(admin, vi.fn()), req);
    expect(result.skipped).toBe(1);
    expect(finished).toEqual([{ channel: 'sms', status: 'skipped' }]);
  });

  it('sends once to the normalised number, and skips users with no number', async () => {
    const send = vi.fn(async () => {});
    const provider = { name: 'fake', send };
    const withPhone = fakeAdmin('0772 123 456');
    const ports = createSupabaseNotifyPorts(withPhone.admin, vi.fn(), provider);
    expect((await notify(ports, req)).sent).toBe(1);
    expect((await notify(ports, req)).alreadySent).toBe(1);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith('+256772123456', 'Case needs a response: Open the app.');

    const noPhone = fakeAdmin(null);
    expect((await notify(createSupabaseNotifyPorts(noPhone.admin, vi.fn(), provider), req)).skipped).toBe(1);
  });
});
