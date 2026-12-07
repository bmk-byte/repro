import React from 'react';
import { useTranslation } from 'react-i18next';
import { FileDown, FileSpreadsheet } from 'lucide-react';
import { toast } from '../../lib/toast';
import { reportError } from '../../lib/errorReporting';
import { fetchCountries, type Country } from '../../lib/data/countries';
import { ChartCard } from '../../components/charts';
import { Button, ErrorState, Input, LoadingState, Select } from '../../components/ui';
import { fetchIndicator, pickBaseline, pickTarget, type IndicatorFilters, type IndicatorResponse } from './api';
import { DisaggregationBar, KpiTile, TargetsVsActuals, TimeSeries } from './components';
import { exportIndicatorPdf, exportIndicatorXlsx, type ExportLabels } from '../export/indicatorExport';

const MODULE = 'repropulse';
const CODE = 'REPRO-DEMO-1';

function defaultPeriod(): Pick<IndicatorFilters, 'from' | 'to'> {
  const now = new Date();
  const from = new Date(Date.UTC(now.getUTCFullYear() - 1, now.getUTCMonth() + 1, 1));
  return { from: from.toISOString().slice(0, 10), to: now.toISOString().slice(0, 10) };
}

/**
 * Demonstrates the indicator engine with REPRO-DEMO-1. Everything on this
 * page (tiles, charts, exports) comes from one server response, so the
 * numbers on screen and in every export always agree.
 */
export default function IndicatorsPage() {
  const { t } = useTranslation('core');
  const [filters, setFilters] = React.useState<IndicatorFilters>(defaultPeriod);
  const [countries, setCountries] = React.useState<Country[]>([]);
  const [result, setResult] = React.useState<IndicatorResponse | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [failed, setFailed] = React.useState(false);
  const [exporting, setExporting] = React.useState<'pdf' | 'xlsx' | null>(null);

  React.useEffect(() => {
    fetchCountries().then(({ data }) => setCountries(data ?? []));
  }, []);

  const load = React.useCallback(async () => {
    setLoading(true);
    setFailed(false);
    try {
      setResult(await fetchIndicator(CODE, filters));
    } catch (err) {
      reportError(err, { context: 'IndicatorsPage.load', category: 'DATA' });
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }, [filters]);

  React.useEffect(() => {
    load();
  }, [load]);

  const labels: ExportLabels = {
    hidden: t('indicators.hiddenValue'),
    total: t('indicators.total'),
    period: t('indicators.overTime'),
    category: filters.disaggregateBy ? t(`indicators.dimensions.${filters.disaggregateBy}`) : '',
    value: result?.unit ?? t('indicators.total'),
    filters: t('indicators.filters'),
    generated: t('indicators.generated', { at: '' }).trim(),
    suppressedNote: t('indicators.suppressed'),
  };

  const runExport = async (format: 'pdf' | 'xlsx') => {
    if (!result) return;
    setExporting(format);
    try {
      await (format === 'pdf' ? exportIndicatorPdf : exportIndicatorXlsx)(result, MODULE, labels);
    } catch (err) {
      reportError(err, { context: `IndicatorsPage.export.${format}`, category: 'DATA' });
      toast.error(t('indicators.failed'));
    } finally {
      setExporting(null);
    }
  };

  const target = result ? pickTarget(result.targets, filters) : null;
  const baseline = result ? pickBaseline(result.baselines, filters) : null;

  return (
    <div className="max-w-7xl mx-auto px-4 space-y-6">
      <div className="flex flex-col md:flex-row md:items-end md:justify-between gap-4">
        <div>
          <h2 className="text-2xl font-semibold text-stone-900">{t('indicators.title')}</h2>
          <p className="mt-1 text-sm text-stone-500">{t('indicators.subtitle')}</p>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" size="sm" icon={<FileDown className="h-4 w-4" />} disabled={!result} loading={exporting === 'pdf'} onClick={() => runExport('pdf')}>
            {t('indicators.exportPdf')}
          </Button>
          <Button variant="outline" size="sm" icon={<FileSpreadsheet className="h-4 w-4" />} disabled={!result} loading={exporting === 'xlsx'} onClick={() => runExport('xlsx')}>
            {t('indicators.exportXlsx')}
          </Button>
        </div>
      </div>

      <div className="grid gap-4 md:grid-cols-4">
        <Input label={t('indicators.from')} type="date" value={filters.from} max={filters.to} onChange={(e) => e.target.value && setFilters({ ...filters, from: e.target.value })} />
        <Input label={t('indicators.to')} type="date" value={filters.to} min={filters.from} onChange={(e) => e.target.value && setFilters({ ...filters, to: e.target.value })} />
        <Select label={t('indicators.country')} value={filters.countryId ?? ''} onChange={(e) => setFilters({ ...filters, countryId: e.target.value || undefined })}>
          <option value="">{t('indicators.allCountries')}</option>
          {countries.map((c) => (
            <option key={c.id} value={c.id}>{c.name}</option>
          ))}
        </Select>
        <Select label={t('indicators.breakdown')} value={filters.disaggregateBy ?? ''} onChange={(e) => setFilters({ ...filters, disaggregateBy: e.target.value || undefined })}>
          <option value="">{t('indicators.none')}</option>
          <option value="country">{t('indicators.dimensions.country')}</option>
        </Select>
      </div>

      {loading ? (
        <LoadingState />
      ) : failed || !result ? (
        <ErrorState title={t('indicators.failed')} action={<Button variant="secondary" onClick={load}>↻</Button>} />
      ) : (
        <>
          <div className="grid gap-4 md:grid-cols-3">
            <KpiTile label={result.name} value={result.value} unit={result.unit} target={target?.target_value} baseline={baseline?.baseline_value} />
            <div className="md:col-span-2 rounded-xl border border-stone-200 bg-white shadow-card p-4">
              <p className="text-xs font-medium text-stone-500 uppercase tracking-wide mb-3">{t('indicators.targetsVsActuals')}</p>
              <TargetsVsActuals actual={result.value} target={target?.target_value ?? null} />
            </div>
          </div>
          {result.suppressed && <p className="text-sm text-stone-600">{t('indicators.suppressed')}</p>}
          <ChartCard title={t('indicators.overTime')} description={t('indicators.generated', { at: new Date(result.generatedAt).toLocaleString() })}>
            <TimeSeries data={result.series} valueLabel={result.unit ?? t('indicators.total')} />
          </ChartCard>
          {filters.disaggregateBy && (
            <ChartCard title={t('indicators.byCategory', { name: t(`indicators.dimensions.${filters.disaggregateBy}`) })}>
              <DisaggregationBar data={result.breakdown} valueLabel={result.unit ?? t('indicators.total')} />
            </ChartCard>
          )}
        </>
      )}
    </div>
  );
}
