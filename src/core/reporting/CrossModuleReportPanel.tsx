import React from 'react';
import { useTranslation } from 'react-i18next';
import { Download } from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { reportError } from '../../lib/errorReporting';
import { downloadCsv, toCsv } from '../../lib/csv';
import { Button, Card, EmptyState, ErrorState, Input, LoadingState } from '../../components/ui';

interface ReportRow {
  module: string;
  metric: string;
  country_name: string | null;
  district_name: string | null;
  month: string;
  value: number | null;
  suppressed: boolean;
}

const isoMonthStart = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`;
const isoToday = () => new Date().toISOString().slice(0, 10);

/**
 * Monthly counts per module, country and district (reporting_module_activity).
 * Counts only; the database decides which modules the caller may see and
 * hides small Sawa Sawa case counts. Every run is written to the audit log.
 */
export default function CrossModuleReportPanel() {
  const { t, i18n } = useTranslation('core');
  const [from, setFrom] = React.useState(() => {
    const d = new Date();
    d.setMonth(d.getMonth() - 11);
    return isoMonthStart(d);
  });
  const [to, setTo] = React.useState(isoToday);
  const [rows, setRows] = React.useState<ReportRow[] | null>(null);
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const run = React.useCallback(async () => {
    setLoading(true);
    setError(null);
    const { data, error: err } = await supabase.rpc('reporting_module_activity', { p_from: from, p_to: to, p_modules: null });
    if (err) {
      if (err.code !== '42501' && err.code !== '22023') reportError(err, { context: 'CrossModuleReportPanel', category: 'DATA' });
      setError(err.code === '22023' ? t('reporting.badPeriod') : err.code === '42501' ? t('reporting.notAllowed') : t('reporting.loadFailed'));
      setRows(null);
    } else {
      setRows((data ?? []) as ReportRow[]);
    }
    setLoading(false);
  }, [from, to, t]);

  React.useEffect(() => {
    void run();
    // Run once on open; afterwards on request.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const monthLabel = (m: string) => new Date(`${m}T00:00:00`).toLocaleDateString(i18n.language, { year: 'numeric', month: 'short' });
  const valueLabel = (r: ReportRow) => (r.suppressed ? t('reporting.suppressed') : String(r.value ?? 0));

  const exportCsv = () => {
    if (!rows) return;
    downloadCsv(
      toCsv([
        [t('reporting.month'), t('reporting.module'), t('reporting.measure'), t('reporting.country'), t('reporting.district'), t('reporting.value')],
        ...rows.map((r) => [r.month, t(`modules.${r.module}`, { defaultValue: r.module }), t(`reporting.metrics.${r.metric}`, { defaultValue: r.metric }),
          r.country_name ?? '', r.district_name ?? '', valueLabel(r)]),
      ]),
      `cross-module-report_${from}_${to}.csv`
    );
  };

  return (
    <div className="max-w-6xl mx-auto px-4 space-y-4">
      <div>
        <h1 className="text-2xl font-semibold text-stone-900">{t('reporting.title')}</h1>
        <p className="text-sm text-stone-500 mt-1 max-w-3xl">{t('reporting.intro')}</p>
      </div>
      <Card className="flex flex-wrap items-end gap-3">
        <Input type="date" label={t('reporting.from')} value={from} max={to} onChange={(e) => setFrom(e.target.value)} />
        <Input type="date" label={t('reporting.to')} value={to} min={from} onChange={(e) => setTo(e.target.value)} />
        <Button onClick={() => void run()} loading={loading}>{t('reporting.run')}</Button>
        <Button variant="secondary" onClick={exportCsv} disabled={!rows || rows.length === 0}>
          <Download className="h-4 w-4" />{t('reporting.csv')}
        </Button>
      </Card>

      {loading && rows === null ? <LoadingState /> : error ? (
        <ErrorState description={error} action={<Button variant="secondary" onClick={() => void run()}>{t('reporting.retry')}</Button>} />
      ) : rows && rows.length === 0 ? (
        <EmptyState title={t('reporting.empty')} />
      ) : rows ? (
        <Card className="overflow-x-auto">
          <table className="min-w-full text-sm">
            <thead>
              <tr className="text-left text-stone-500 border-b border-stone-200">
                {[t('reporting.month'), t('reporting.module'), t('reporting.measure'), t('reporting.country'), t('reporting.district'), t('reporting.value')].map((h) => (
                  <th key={h} className="px-2 py-2 font-medium whitespace-nowrap">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={i} className="border-b border-stone-100 last:border-0">
                  <td className="px-2 py-2 whitespace-nowrap">{monthLabel(r.month)}</td>
                  <td className="px-2 py-2">{t(`modules.${r.module}`, { defaultValue: r.module })}</td>
                  <td className="px-2 py-2">{t(`reporting.metrics.${r.metric}`, { defaultValue: r.metric })}</td>
                  <td className="px-2 py-2">{r.country_name ?? '—'}</td>
                  <td className="px-2 py-2">{r.district_name ?? '—'}</td>
                  <td className="px-2 py-2 text-right tabular-nums" title={r.suppressed ? t('reporting.suppressedHelp') : undefined}>{valueLabel(r)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      ) : null}
    </div>
  );
}
