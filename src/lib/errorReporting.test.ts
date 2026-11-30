import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as Sentry from '@sentry/react';
import { initErrorReporting, reportError } from './errorReporting';
import { isNetworkError, retryOnNetworkError } from './networkErrors';

vi.mock('@sentry/react', () => ({ init: vi.fn(), captureException: vi.fn() }));

const networkFailure = {
  code: '',
  details: 'TypeError: Failed to fetch\n    at main.js:515',
  hint: '',
  message: 'TypeError: Failed to fetch',
};

describe('isNetworkError', () => {
  it('recognises dropped connections across browsers', () => {
    expect(isNetworkError(networkFailure)).toBe(true);
    expect(isNetworkError(new TypeError('Failed to fetch'))).toBe(true);
    expect(isNetworkError(new TypeError('Failed to fetch (example.supabase.co)'))).toBe(true);
    expect(isNetworkError(new TypeError('Load failed'))).toBe(true);
    expect(isNetworkError(new TypeError('NetworkError when attempting to fetch resource.'))).toBe(true);
  });

  it('ignores stale-deploy chunk failures, server errors and non-errors', () => {
    expect(isNetworkError(new TypeError('Failed to fetch dynamically imported module: /assets/x.js'))).toBe(false);
    expect(isNetworkError({ code: '42501', message: 'permission denied for table cases' })).toBe(false);
    expect(isNetworkError(null)).toBe(false);
    expect(isNetworkError('Failed to fetch')).toBe(false);
  });
});

describe('retryOnNetworkError', () => {
  it('retries a dropped connection and returns the result', async () => {
    const fn = vi.fn().mockRejectedValueOnce(networkFailure).mockResolvedValue('ok');
    await expect(retryOnNetworkError(fn, [0, 0])).resolves.toBe('ok');
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it('gives up once the retries run out', async () => {
    const fn = vi.fn().mockRejectedValue(networkFailure);
    await expect(retryOnNetworkError(fn, [0, 0])).rejects.toBe(networkFailure);
    expect(fn).toHaveBeenCalledTimes(3);
  });

  it('does not retry an error the server answered with', async () => {
    const denied = { code: '42501', message: 'permission denied' };
    const fn = vi.fn().mockRejectedValue(denied);
    await expect(retryOnNetworkError(fn, [0, 0])).rejects.toBe(denied);
    expect(fn).toHaveBeenCalledTimes(1);
  });
});

describe('reportError', () => {
  beforeEach(() => {
    vi.stubEnv('VITE_SENTRY_DSN', 'https://key@example.invalid/1');
    vi.mocked(Sentry.captureException).mockClear();
  });
  afterEach(() => vi.unstubAllEnvs());

  const lastCall = () => {
    const [error, hint] = vi.mocked(Sentry.captureException).mock.calls[0];
    return { error: error as Error, hint: hint as Record<string, unknown> };
  };

  it('reports a Supabase error as a named Error without row values', () => {
    reportError(
      {
        code: '23505',
        details: 'Key (email)=(someone@example.org) already exists.',
        hint: 'private hint',
        message: 'duplicate key value violates unique constraint "profiles_email_key"',
      },
      { context: 'saveProfile', category: 'DATA' }
    );

    const { error, hint } = lastCall();
    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe('SupabaseError');
    expect(hint.tags).toEqual({ category: 'DATA', error_code: '23505' });
    expect(hint.fingerprint).toEqual(['SupabaseError', 'saveProfile', '23505']);
    expect(hint.level).toBeUndefined();

    const sent = JSON.stringify([error.message, error.stack, Object.entries(error), hint]);
    expect(sent).not.toContain('someone@example.org');
    expect(sent).not.toContain('private hint');
  });

  it('reports a dropped connection as a tagged warning', () => {
    reportError(networkFailure, { context: 'DashboardApp.fetchDashboardStats', category: 'DATA' });

    const { error, hint } = lastCall();
    expect(error.name).toBe('NetworkError');
    expect(hint.level).toBe('warning');
    expect(hint.tags).toMatchObject({ category: 'DATA', network_failure: 'true' });
  });

  it('passes real errors through with their own stack and grouping', () => {
    const original = new TypeError('Cannot read properties of null');
    reportError(original);

    const { error, hint } = lastCall();
    expect(error).toBe(original);
    expect(hint.fingerprint).toBeUndefined();
  });

  it('drops logged objects from console breadcrumbs but keeps the text', () => {
    initErrorReporting();
    const options = vi.mocked(Sentry.init).mock.lastCall?.[0];
    const result = options?.beforeBreadcrumb?.({
      category: 'console',
      message: 'Error saving profile: [object Object]',
      data: {
        logger: 'console',
        arguments: ['Error saving profile:', { details: 'Key (email)=(someone@example.org)' }],
      },
    });

    expect(result).toMatchObject({ message: 'Error saving profile: [object Object]', data: { logger: 'console' } });
    expect(JSON.stringify(result)).not.toContain('someone@example.org');
  });

  it('sends nothing when no DSN is configured', () => {
    vi.stubEnv('VITE_SENTRY_DSN', '');
    reportError(new Error('x'));
    expect(Sentry.captureException).not.toHaveBeenCalled();
  });
});
