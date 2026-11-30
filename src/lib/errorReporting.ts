import * as Sentry from '@sentry/react';
import { isNetworkError } from './networkErrors';

/**
 * Production error reporting. No-op unless VITE_SENTRY_DSN is set, so local
 * development and any deployment that hasn't configured a DSN yet keep
 * working exactly as before — this only adds visibility, it never gates
 * anything.
 */
export const initErrorReporting = () => {
  const dsn = import.meta.env.VITE_SENTRY_DSN;

  if (!dsn) {
    if (import.meta.env.DEV) {
      console.info('VITE_SENTRY_DSN not set — error reporting disabled.');
    }
    return;
  }

  Sentry.init({
    dsn,
    environment: import.meta.env.MODE,
    tracesSampleRate: 0.1,
    // Sentry records console output as breadcrumbs, with every logged object
    // attached. The app logs raw Supabase errors, whose `details` can hold
    // row values, so keep the text of the log line and drop the objects.
    beforeBreadcrumb: (breadcrumb) => {
      if (breadcrumb.category === 'console' && breadcrumb.data) {
        delete breadcrumb.data.arguments;
      }
      return breadcrumb;
    },
  });
};

/**
 * Broad operational category for an error, used as a Sentry tag so events
 * can be filtered/alerted on without parsing free-text messages. Keep this
 * list small and stable — it's meant to answer "what kind of problem is
 * this" at a glance in the Sentry issue list, not to replace `context`.
 */
export type ErrorCategory =
  | 'SECURITY'
  | 'RELIABILITY'
  | 'PERFORMANCE'
  | 'DATA'
  | 'AUTHENTICATION'
  | 'DEPLOYMENT';

interface ReportErrorOptions extends Record<string, unknown> {
  category?: ErrorCategory;
}

/**
 * supabase-js returns database errors as plain `{ code, details, hint,
 * message }` objects. Sentry can't name or group those ("Object captured as
 * exception with keys: ...") and attaches the whole object to the event.
 *
 * Turns them into real Errors, keeping only the message and code. `details`
 * and `hint` are dropped on purpose: Postgres puts row values in them, e.g.
 * "Key (email)=(someone@example.org) already exists".
 */
const toError = (error: unknown): { error: Error; code?: string; converted: boolean } => {
  if (error instanceof Error) return { error, converted: false };

  if (error && typeof error === 'object') {
    const { message, code } = error as { message?: unknown; code?: unknown };
    const codeText = typeof code === 'string' && code ? code : undefined;
    const result = new Error(typeof message === 'string' && message ? message : 'Request failed without a message');
    result.name = isNetworkError(error) ? 'NetworkError' : 'SupabaseError';
    return { error: result, code: codeText, converted: true };
  }

  return { error: new Error(String(error)), converted: true };
};

/**
 * Report an error that was already handled locally (e.g. inside an
 * ErrorBoundary or a caught rejection) — a no-op if reporting isn't
 * configured.
 *
 * `context.category` (if provided) is sent as a Sentry tag (`category`) so
 * issues can be filtered by SECURITY/RELIABILITY/PERFORMANCE/DATA/
 * AUTHENTICATION/DEPLOYMENT in the Sentry UI. Everything else in `context`
 * is attached as extra data. Never pass raw request bodies, tokens,
 * passwords, or full case/user records here — only identifiers and
 * operation names.
 */
export const reportError = (error: unknown, context?: ReportErrorOptions) => {
  if (!import.meta.env.VITE_SENTRY_DSN) return;
  const { category, ...extra } = context ?? {};
  const { error: reportable, code, converted } = toError(error);
  const network = isNetworkError(error);

  const tags: Record<string, string> = {};
  if (category) tags.category = category;
  if (code) tags.error_code = code;
  if (network) {
    tags.network_failure = 'true';
    tags.browser_online = String(navigator.onLine);
  }

  Sentry.captureException(reportable, {
    // A dropped connection is worth counting (a spike means an outage), but
    // it isn't a bug in the app.
    level: network ? 'warning' : undefined,
    tags: Object.keys(tags).length > 0 ? tags : undefined,
    extra: Object.keys(extra).length > 0 ? extra : undefined,
    // Converted errors are all created in toError(), so group them by
    // operation and error code instead of by stack trace.
    fingerprint: converted
      ? [reportable.name, typeof extra.context === 'string' ? extra.context : 'unknown', code ?? reportable.message]
      : undefined,
  });
};
