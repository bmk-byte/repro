// Small helpers shared by the Sawa Sawa screens.
import React from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Card, ErrorState, LoadingState } from '../components/ui';
import { SscDataError } from './data/api';

/** Loads data once (and again on reload()); errors are shown, not thrown. */
// eslint-disable-next-line react-refresh/only-export-components
export function useLoad<T>(load: () => Promise<T>, deps: React.DependencyList) {
  const [data, setData] = React.useState<T | null>(null);
  const [error, setError] = React.useState<unknown>(null);
  const [loading, setLoading] = React.useState(true);
  const [tick, setTick] = React.useState(0);
  React.useEffect(() => {
    let cancelled = false;
    setLoading(true);
    load()
      .then((d) => {
        if (!cancelled) {
          setData(d);
          setError(null);
        }
      })
      .catch((e) => !cancelled && setError(e))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, tick]);
  return { data, error, loading, reload: () => setTick((n) => n + 1) };
}

/** A database refusal is shown as its own message; anything else as a generic one. */
// eslint-disable-next-line react-refresh/only-export-components
export function errorText(err: unknown, fallback: string): string {
  if (err instanceof SscDataError && err.message && !err.message.startsWith('survivor_')) return err.message;
  return fallback;
}

export function Loadable<T>({ state, children }: { state: { data: T | null; error: unknown; loading: boolean; reload: () => void }; children: (data: T) => React.ReactNode }) {
  const { t } = useTranslation('sawasawa');
  if (state.loading && state.data === null) return <LoadingState />;
  if (state.error) {
    return (
      <ErrorState
        description={errorText(state.error, t('common.loadFailed'))}
        action={<Button variant="secondary" onClick={state.reload}>{t('common.retry')}</Button>}
      />
    );
  }
  return <>{state.data !== null ? children(state.data) : null}</>;
}

export function PageHeader({ title, description, actions }: { title: string; description?: string; actions?: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-3 mb-4">
      <div>
        <h2 className="text-xl font-semibold text-stone-900">{title}</h2>
        {description && <p className="text-sm text-stone-500 mt-1 max-w-2xl">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </div>
  );
}

export function Section({ title, children, actions }: { title: string; children: React.ReactNode; actions?: React.ReactNode }) {
  return (
    <Card className="mb-4">
      <div className="flex items-center justify-between gap-2 mb-3">
        <h3 className="font-semibold text-stone-800">{title}</h3>
        {actions}
      </div>
      {children}
    </Card>
  );
}

export function Table({ head, rows, empty }: { head: string[]; rows: React.ReactNode[][]; empty: string }) {
  if (rows.length === 0) return <p className="text-sm text-stone-500 py-4">{empty}</p>;
  return (
    <div className="overflow-x-auto -mx-2">
      <table className="min-w-full text-sm">
        <thead>
          <tr className="text-left text-stone-500 border-b border-stone-200">
            {head.map((h) => <th key={h} className="px-2 py-2 font-medium whitespace-nowrap">{h}</th>)}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className="border-b border-stone-100 last:border-0">
              {r.map((c, j) => <td key={j} className="px-2 py-2 align-top">{c}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Today in the user's time zone, as YYYY-MM-DD. */
// eslint-disable-next-line react-refresh/only-export-components
export function today(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** A Date as a value for <input type="datetime-local">, in local time. */
// eslint-disable-next-line react-refresh/only-export-components
export function toLocalInput(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

// eslint-disable-next-line react-refresh/only-export-components
export function formatDateTime(iso: string | null | undefined, locale?: string): string {
  if (!iso) return '—';
  return new Date(iso).toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' });
}

// eslint-disable-next-line react-refresh/only-export-components
export function formatDate(iso: string | null | undefined, locale?: string): string {
  if (!iso) return '—';
  return new Date(iso.length === 10 ? `${iso}T00:00:00` : iso).toLocaleDateString(locale, { dateStyle: 'medium' });
}

/** Warns before the tab is closed while a form has unsent changes (brief §2.9). */
// eslint-disable-next-line react-refresh/only-export-components
export function useUnsavedWarning(dirty: boolean) {
  React.useEffect(() => {
    if (!dirty) return;
    const handler = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [dirty]);
}
