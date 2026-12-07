import { describe, it, expect } from 'vitest';
import { escapeHtml, renderEmail, validateEmailContent, EMAIL_LIMITS } from '../../supabase/functions/_shared/emailTemplate';

describe('server-side email template', () => {
  it('escapes markup so caller text can never become HTML or a link', () => {
    const html = renderEmail({
      heading: '<script>alert(1)</script>',
      body: 'Click <a href="https://evil.example">here</a> & "verify"',
    });
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<a ');
    expect(html).not.toContain('href="');
    // The would-be link survives only as visible, inert text.
    expect(html).toContain('&lt;a href=&quot;https://evil.example&quot;&gt;');
    expect(html).toContain('&lt;script&gt;');
    expect(html).toContain('&amp; &quot;verify&quot;');
  });

  it('escapes all five HTML-significant characters', () => {
    expect(escapeHtml(`<>&"'`)).toBe('&lt;&gt;&amp;&quot;&#39;');
  });

  it('accepts the content the app sends', () => {
    expect(
      validateEmailContent({ subject: 'We received your submission', heading: 'Submission Received', body: 'Thanks.' })
    ).toBeNull();
  });

  it('rejects missing, oversized and multi-line content', () => {
    expect(validateEmailContent({ subject: 'x', heading: 'y' })).toMatch(/body is required/);
    expect(validateEmailContent({ subject: 'x', heading: 'y', body: 'z'.repeat(EMAIL_LIMITS.body + 1) })).toMatch(/longer/);
    expect(validateEmailContent({ subject: 'a\r\nBcc: victim@example.org', heading: 'y', body: 'z' })).toMatch(/single line/);
    expect(validateEmailContent({ subject: 'x', heading: 'y', body: 42 })).toMatch(/body is required/);
  });
});
