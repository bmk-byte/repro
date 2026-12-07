// Branded notification email, rendered on the server.
//
// send-email used to accept ready-made HTML from the browser, so any
// signed-in user could send any markup (including links) under the
// ReproPulse sender. Callers now send plain text only; this module escapes it
// and wraps it in the fixed layout. There are deliberately no links or
// buttons: nothing a caller sends can become a clickable URL.
//
// Pure TypeScript with no Deno APIs, so Vitest can test it
// (src/test/emailTemplate.test.ts).

export const EMAIL_LIMITS = {
  subject: 200,
  heading: 200,
  body: 5000,
} as const;

export interface EmailContent {
  subject: string;
  heading: string;
  body: string;
}

const HTML_ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (ch) => HTML_ESCAPES[ch]);
}

/** Returns an error message, or null when the content is acceptable. */
export function validateEmailContent(input: Partial<Record<keyof EmailContent, unknown>>): string | null {
  for (const field of ['subject', 'heading', 'body'] as const) {
    const value = input[field];
    if (typeof value !== 'string' || value.trim() === '') return `${field} is required`;
    if (value.length > EMAIL_LIMITS[field]) return `${field} is longer than ${EMAIL_LIMITS[field]} characters`;
  }
  // Subjects are a single header line: refuse line breaks outright.
  if (/[\r\n]/.test(input.subject as string)) return 'subject must be a single line';
  return null;
}

export function renderEmail({ heading, body }: Pick<EmailContent, 'heading' | 'body'>): string {
  return `
    <div style="font-family: Arial, sans-serif; max-width: 480px; margin: 0 auto;">
      <div style="background: #9C1D20; padding: 20px 24px; border-radius: 8px 8px 0 0;">
        <span style="color: #fff; font-size: 18px; font-weight: 600;">ReproPulse</span>
      </div>
      <div style="border: 1px solid #E7E3DB; border-top: none; border-radius: 0 0 8px 8px; padding: 24px;">
        <h1 style="margin: 0 0 12px; font-size: 18px; color: #25211A;">${escapeHtml(heading)}</h1>
        <p style="margin: 0; font-size: 14px; line-height: 1.6; color: #524A3C; white-space: pre-line;">${escapeHtml(body)}</p>
      </div>
    </div>
  `;
}
