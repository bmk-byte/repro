import { createClient } from 'npm:@supabase/supabase-js@2';
import { buildCorsHeaders } from '../_shared/cors.ts';
import { renderEmail, validateEmailContent } from '../_shared/emailTemplate.ts';

const RESEND_API_KEY = Deno.env.get('RESEND_API_KEY');
const EMAIL_FROM = Deno.env.get('EMAIL_FROM') ?? 'onboarding@resend.dev';

/** Uniform `{ error, code?, status }` shape for this function's error responses. */
function errorResponse(message: string, status: number, extraHeaders: Record<string, string> = {}, code?: string): Response {
  return new Response(
    JSON.stringify({ error: message, code, status }),
    { status, headers: { ...extraHeaders, 'Content-Type': 'application/json' } }
  );
}

// 20 emails/hour/user — generous for legitimate use (submission confirmations,
// moderation decisions, moderator grant/revoke notices) while closing the
// open-relay-via-Resend risk of an unthrottled authenticated-only function.
const RATE_LIMIT_MAX = 20;
const RATE_LIMIT_WINDOW_SECONDS = 60 * 60;

// Callers send plain text; the HTML is built here from a fixed, escaped
// template (see _shared/emailTemplate.ts). Raw HTML from the browser is no
// longer accepted.
interface SendEmailRequest {
  to?: unknown;
  subject?: unknown;
  heading?: unknown;
  body?: unknown;
  html?: unknown;
}

Deno.serve(async (req) => {
  const corsHeaders = buildCorsHeaders(req);

  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  if (!RESEND_API_KEY) {
    return errorResponse('RESEND_API_KEY is not configured', 500, corsHeaders);
  }

  // Only signed-in users may trigger an email send
  const authHeader = req.headers.get('Authorization');
  if (!authHeader) {
    return errorResponse('Missing Authorization header', 401, corsHeaders);
  }

  const supabase = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_ANON_KEY')!,
    { global: { headers: { Authorization: authHeader } } }
  );

  const { data: { user }, error: authError } = await supabase.auth.getUser();
  if (authError || !user) {
    return errorResponse('Unauthorized', 401, corsHeaders);
  }

  // Fail OPEN on limiter unavailability — availability of the email feature
  // matters more than perfect rate limiting for a low-volume transactional
  // sender, and a limiter outage should never block a real notification.
  try {
    const { data: allowed, error: rateLimitError } = await supabase.rpc('check_rate_limit', {
      p_key: `send-email:${user.id}`,
      p_max_count: RATE_LIMIT_MAX,
      p_window_seconds: RATE_LIMIT_WINDOW_SECONDS,
    });

    if (!rateLimitError && allowed === false) {
      return errorResponse('Too many emails sent. Please try again later.', 429, corsHeaders, 'rate_limited');
    }
  } catch (err) {
    console.error('send-email rate limit check failed, failing open:', err);
  }

  let body: SendEmailRequest;
  try {
    body = await req.json();
  } catch {
    return errorResponse('Invalid JSON body', 400, corsHeaders);
  }

  if (body.html !== undefined) {
    return errorResponse('Raw html is no longer accepted; send heading and body instead', 400, corsHeaders, 'html_not_accepted');
  }

  const { to } = body;
  if (typeof to !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to.trim())) {
    return errorResponse('to must be a single email address', 400, corsHeaders);
  }

  const invalid = validateEmailContent(body);
  if (invalid) {
    return errorResponse(invalid, 400, corsHeaders);
  }
  const subject = body.subject as string;
  const heading = body.heading as string;
  const text = body.body as string;

  // Only addresses the app has a reason to email (see migration
  // 20261207090100_restrict_email_recipients.sql). Fails CLOSED: unlike the
  // rate limiter above, an unchecked recipient would reopen the relay.
  const { data: recipientAllowed, error: recipientError } = await supabase.rpc('email_recipient_allowed', {
    p_recipient: to,
  });
  if (recipientError) {
    console.error('send-email recipient check failed, refusing:', recipientError.message);
    return errorResponse('Could not verify the recipient', 503, corsHeaders, 'recipient_check_failed');
  }
  if (recipientAllowed !== true) {
    return errorResponse('Recipient not allowed', 403, corsHeaders, 'recipient_not_allowed');
  }

  const html = renderEmail({ heading, body: text });

  const resendRes = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${RESEND_API_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ from: EMAIL_FROM, to: to.trim(), subject, html }),
  });

  const resendData = await resendRes.json();

  return new Response(JSON.stringify(resendData), {
    status: resendRes.status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
});
