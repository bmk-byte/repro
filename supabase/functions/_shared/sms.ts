// SMS for notify() (channel 'sms'). OFF until a provider is chosen.
//
// Nothing is sent unless BOTH are true:
//   1. the function secret SMS_PROVIDER names a provider below, and
//   2. a notification type lists 'sms' in core_notification_types.channels
//      (none does today).
// Until then every SMS delivery is recorded as 'skipped'.
//
// Providers:
//   africastalking  SMS_PROVIDER=africastalking, AT_USERNAME, AT_API_KEY,
//                   optional SMS_SENDER_ID. AT_USERNAME=sandbox uses the
//                   sandbox API, which sends nothing to real phones.
// Adding another provider means one more case in createSmsProvider() that
// returns an SmsProvider; nothing else changes.
//
// Text: notify() already refuses titles and bodies that look like they hold
// personal details; smsText() also strips control characters and caps the
// length at two SMS segments, so a long body cannot run up costs.
//
// Pure TypeScript with no Deno APIs (fetch is passed in), so Vitest can
// test it: src/test/sms.test.ts.

export interface SmsProvider {
  readonly name: string;
  /** `to` is E.164 without spaces, e.g. +256772123456. Throws on failure. */
  send(to: string, text: string): Promise<void>;
}

export class SmsConfigError extends Error {}

/** Two GSM-7 segments. */
export const SMS_MAX_LENGTH = 306;

/**
 * A phone number as typed in a profile, as E.164 (+ and 8 to 15 digits), or
 * null if it cannot be one. Local numbers starting with 0 get
 * `defaultCountryCode` (Uganda, 256, unless told otherwise).
 */
export function normaliseMsisdn(raw: string | null | undefined, defaultCountryCode = '256'): string | null {
  if (!raw) return null;
  let s = raw.trim().replace(/[\s\-().]/g, '');
  if (s.startsWith('+')) s = s.slice(1);
  else if (s.startsWith('00')) s = s.slice(2);
  else if (s.startsWith('0')) s = defaultCountryCode + s.slice(1);
  if (!/^[1-9]\d{7,14}$/.test(s)) return null;
  return `+${s}`;
}

export function smsText(text: string): string {
  // Control characters become spaces (no regex, so no lint exceptions in Deno or ESLint).
  const flat = Array.from(text, (ch) => (ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127 ? ' ' : ch)).join('');
  const clean = flat.replace(/\s+/g, ' ').trim();
  return clean.length <= SMS_MAX_LENGTH ? clean : `${clean.slice(0, SMS_MAX_LENGTH - 1)}…`;
}

type Env = (name: string) => string | undefined;
type Fetch = (input: string, init: RequestInit) => Promise<Response>;

/** The configured provider, or null when SMS is off. Throws SmsConfigError when half-configured. */
export function createSmsProvider(env: Env, fetchImpl: Fetch): SmsProvider | null {
  const provider = (env('SMS_PROVIDER') ?? '').trim().toLowerCase();
  if (provider === '' || provider === 'none') return null;

  if (provider === 'africastalking') {
    const username = env('AT_USERNAME');
    const apiKey = env('AT_API_KEY');
    if (!username || !apiKey) throw new SmsConfigError('africastalking needs AT_USERNAME and AT_API_KEY');
    return africasTalking({ username, apiKey, senderId: env('SMS_SENDER_ID') || undefined }, fetchImpl);
  }

  throw new SmsConfigError(`Unknown SMS_PROVIDER: ${provider}`);
}

function africasTalking(cfg: { username: string; apiKey: string; senderId?: string }, fetchImpl: Fetch): SmsProvider {
  const url = cfg.username === 'sandbox'
    ? 'https://api.sandbox.africastalking.com/version1/messaging'
    : 'https://api.africastalking.com/version1/messaging';
  return {
    name: 'africastalking',
    async send(to, text) {
      const form = new URLSearchParams({ username: cfg.username, to, message: text });
      if (cfg.senderId) form.set('from', cfg.senderId);
      const res = await fetchImpl(url, {
        method: 'POST',
        headers: { apiKey: cfg.apiKey, Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
        body: form.toString(),
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) throw new Error(`africastalking returned ${res.status}`);
      const data = (await res.json().catch(() => null)) as
        { SMSMessageData?: { Recipients?: { status?: string; statusCode?: number }[] } } | null;
      const recipient = data?.SMSMessageData?.Recipients?.[0];
      // 100 Processed, 101 Sent, 102 Queued are successes.
      if (!recipient || ![100, 101, 102].includes(Number(recipient.statusCode))) {
        throw new Error(`africastalking refused the message: ${recipient?.status ?? 'no recipient in response'}`);
      }
    },
  };
}
