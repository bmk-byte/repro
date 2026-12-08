import React from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Card, Input, Select } from '../../components/ui';
import { fetchIndicator, pickBaseline, pickTarget, type IndicatorFilters, type IndicatorResponse } from '../../core/indicators/api';
import { KpiTile } from '../../core/indicators/components/KpiTile';
import { TimeSeries } from '../../core/indicators/components/TimeSeries';
import { DisaggregationBar } from '../../core/indicators/components/DisaggregationBar';
import { TargetsVsActuals } from '../../core/indicators/components/TargetsVsActuals';
import { useSsc } from '../SscContext';
import { activityLog } from '../data/api';
import { monthRange, programmeYearRange, quarterRange } from '../data/logic';
import { SSC_INDICATORS } from '../exports';
import { Loadable, PageHeader, Section, Table, errorText, formatDateTime, useLoad } from '../ui';

const DISAGGREGATIONS: Record<string, string[]> = {
  'SSC-O1-1': ['country', 'organisation', 'sex'], 'SSC-O2-1': ['case_type', 'district', 'organisation'],
  'SSC-O2-2': ['case_type', 'organisation'], 'SSC-O2-3': ['service_type', 'organisation'], 'SSC-O2-4': ['organisation'],
  'SSC-O2-5': ['organisation', 'case_type'], 'SSC-O3-1': ['district', 'organisation'], 'SSC-O3-2': ['sex', 'age_band'],
  'SSC-O3-3': ['actor_type'], 'SSC-O3-4': ['sex', 'age_band', 'district'], 'SSC-O4-1': ['status'], 'SSC-O4-2': ['counterpart_type'],
  'SSC-O4-3': ['country'], 'SSC-O4-4': [], 'SSC-O4-5': ['type'], 'SSC-O4-6': ['organisation', 'cohort'],
};

/** Targets against actuals for the 16 indicators, with a breakdown per indicator (brief §2.8). */
export default function DashboardPage() {
  const { t } = useTranslation('sawasawa');
  const { access, organisations } = useSsc();
  const [period, setPeriod] = React.useState<'month' | 'quarter' | 'year' | 'custom'>('year');
  const [custom, setCustom] = React.useState(programmeYearRange(new Date()));
  const [org, setOrg] = React.useState('');
  const [selected, setSelected] = React.useState('SSC-O2-1');
  const [by, setBy] = React.useState('');

  const range = period === 'month' ? monthRange(new Date()) : period === 'quarter' ? quarterRange(new Date()) : period === 'year' ? programmeYearRange(new Date()) : custom;
  const filters: IndicatorFilters = { ...range, organisationId: org || undefined };
  const key = `${filters.from}|${filters.to}|${org}`;

  const all = useLoad(async () => {
    const settled = await Promise.allSettled(SSC_INDICATORS.map((i) => fetchIndicator(i.code, filters)));
    return settled.map((s, i) => ({ code: SSC_INDICATORS[i].code, result: s.status === 'fulfilled' ? s.value : null }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  const detail = useLoad(() => fetchIndicator(selected, { ...filters, disaggregateBy: by || undefined }), [key, selected, by]);
  const orgChoices = access.isCoordinator || access.isProgrammeOfficer || access.isMeOfficer || access.roles.has('viewer')
    ? organisations : organisations.filter((o) => [...access.supervisedOrgs, ...access.sscOrgs].includes(o.id));

  const show = (r: IndicatorResponse) => {
    const target = pickTarget(r.targets, filters)?.target_value ?? null;
    const baseline = pickBaseline(r.baselines, filters)?.baseline_value ?? null;
    return { target, baseline };
  };

  return (
    <>
      <PageHeader title={t('dashboard.title')} description={access.roles.has('viewer') || access.sscOrgs.length > 0 ? t('dashboard.suppressedIntro') : undefined} />
      <Card className="mb-4 grid gap-3 sm:grid-cols-4 items-end">
        <Select label={t('dashboard.period')} value={period} onChange={(e) => setPeriod(e.target.value as typeof period)}>
          <option value="month">{t('dashboard.thisMonth')}</option>
          <option value="quarter">{t('dashboard.thisQuarter')}</option>
          <option value="year">{t('dashboard.programmeYear')}</option>
          <option value="custom">{t('dashboard.custom')}</option>
        </Select>
        {period === 'custom' && (
          <>
            <Input type="date" label={t('dashboard.from')} value={custom.from} onChange={(e) => setCustom({ ...custom, from: e.target.value })} />
            <Input type="date" label={t('dashboard.to')} value={custom.to} min={custom.from} onChange={(e) => setCustom({ ...custom, to: e.target.value })} />
          </>
        )}
        {orgChoices.length > 1 && (
          <Select label={t('common.organisation')} value={org} onChange={(e) => setOrg(e.target.value)}>
            <option value="">{t('common.all')}</option>
            {orgChoices.map((o) => <option key={o.id} value={o.id}>{o.short_name || o.name}</option>)}
          </Select>
        )}
      </Card>

      <Loadable state={all}>
        {(list) => (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4 mb-6">
            {list.map(({ code, result }) => (
              <button key={code} type="button" onClick={() => { setSelected(code); setBy(''); }}
                className={`text-left rounded-xl ${selected === code ? 'ring-2 ring-primary' : ''}`}>
                {result ? (
                  <KpiTile label={`${code} · ${result.name}`} value={result.value} unit={result.unit} {...show(result)} />
                ) : (
                  <Card><p className="text-sm text-stone-500">{code}: {t('dashboard.unavailable')}</p></Card>
                )}
              </button>
            ))}
          </div>
        )}
      </Loadable>

      <Section title={selected}
        actions={(DISAGGREGATIONS[selected] ?? []).length > 0 && (
          <Select label={t('dashboard.breakdown')} value={by} onChange={(e) => setBy(e.target.value)}>
            <option value="">{t('common.none')}</option>
            {DISAGGREGATIONS[selected].map((d) => <option key={d} value={d}>{t(`dimension.${d}`)}</option>)}
          </Select>
        )}>
        <Loadable state={detail}>
          {(r) => (
            <div className="space-y-4">
              <p className="font-medium">{r.name}</p>
              <TargetsVsActuals actual={r.value} target={show(r).target} />
              {r.series.length > 1 && <TimeSeries data={r.series} valueLabel={r.unit ?? ''} />}
              {r.breakdown.length > 0 && <DisaggregationBar data={r.breakdown} valueLabel={r.unit ?? ''} />}
              {r.suppressed && <p className="text-xs text-stone-500">{t('dashboard.suppressedNote')}</p>}
              {access.isCoordinator && selected.startsWith('SSC-O2') && (
                <Link to="/sawasawa/cases" className="text-sm text-primary">{t('dashboard.drillDown')} →</Link>
              )}
            </div>
          )}
        </Loadable>
      </Section>

      {access.canSeeActivityLog && <ActivityLog />}
    </>
  );
}

function ActivityLog() {
  const { t, i18n } = useTranslation('sawasawa');
  const { orgName } = useSsc();
  const to = new Date();
  const from = new Date(to.getTime() - 30 * 86_400_000);
  const state = useLoad(() => activityLog(from.toISOString(), to.toISOString()), []);
  return (
    <Section title={t('dashboard.activity')}>
      <Loadable state={state}>
        {(rows) => (
          <Table empty={t('dashboard.noActivity')}
            head={[t('common.date'), t('common.organisation'), t('dashboard.record'), t('dashboard.action')]}
            rows={rows.slice(0, 100).map((r) => [formatDateTime(r.at, i18n.language), orgName(r.organisation_id), r.entity_type, r.action])} />
        )}
      </Loadable>
      {state.error ? <p className="text-sm text-danger">{errorText(state.error, '')}</p> : null}
    </Section>
  );
}
