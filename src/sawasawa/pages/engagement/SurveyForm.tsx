import React from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Button, Card, Input, Select } from '../../../components/ui';
import { toast } from '../../../lib/toast';
import { reportError } from '../../../lib/errorReporting';
import { useSsc } from '../../SscContext';
import { cachedList } from '../../offline/cached';
import { useSync } from '../../offline/SyncContext';
import type { SurveyPayload } from '../../offline/senders';
import { listProviders } from '../../data/api';
import { AGE_BANDS, SEXES } from '../../data/types';
import { Loadable, PageHeader, errorText, today, useLoad } from '../../ui';

/**
 * Anonymous awareness survey (brief §2.4): no name is taken. A respondent
 * passes with three or more services named correctly and an explanation of
 * how to reach them; the database works that out (ssc_surveys.passed).
 */
export default function SurveyForm() {
  const { t } = useTranslation('sawasawa');
  const navigate = useNavigate();
  const { userId, access, champion, districts, orgName } = useSsc();
  const { save } = useSync();
  const blank = {
    organisationId: champion?.organisation_id ?? access.fieldOrgs[0] ?? '', date: today(), districtId: champion?.district_id ?? '',
    sex: '', ageBand: '', canExplain: false,
  };
  const [form, setForm] = React.useState(blank);
  const [named, setNamed] = React.useState<Record<string, boolean>>({});
  const [other, setOther] = React.useState<{ name: string; correct: boolean }[]>([]);
  const [saving, setSaving] = React.useState(false);
  const providers = useLoad(() => cachedList(userId, 'providers', listProviders), [userId]);

  const services = [
    ...Object.entries(named).filter(([, v]) => v).map(([provider_id]) => ({ provider_id, name: null, correct: true })),
    ...other.filter((o) => o.name.trim()).map((o) => ({ provider_id: null, name: o.name.trim(), correct: o.correct })),
  ];
  const correct = services.filter((s) => s.correct).length;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      const id = crypto.randomUUID();
      const payload: SurveyPayload = {
        survey: {
          id, organisation_id: form.organisationId, survey_date: form.date, district_id: form.districtId || null,
          respondent_sex: form.sex, respondent_age_band: form.ageBand, services, can_explain_access: form.canExplain,
        },
      };
      const outcome = await save('survey', payload as unknown as Record<string, unknown>, id);
      toast.success(outcome === 'queued' ? t('offline.savedOnPhone') : t('engagement.surveySaved'));
      // Ready for the next respondent: keep place and date, clear the answers.
      setNamed({});
      setOther([]);
      setForm({ ...form, sex: '', ageBand: '', canExplain: false });
    } catch (err) {
      reportError(err, { context: 'sawasawa:createSurvey' });
      toast.error(errorText(err, t('common.saveFailed')));
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <PageHeader title={t('engagement.add.surveys')} description={t('engagement.surveyIntro')} />
      <Loadable state={providers}>
        {(list) => (
          <form onSubmit={submit} className="space-y-4 max-w-2xl">
            <Card className="space-y-4">
              {access.fieldOrgs.length > 1 && (
                <Select label={t('common.organisation')} value={form.organisationId} onChange={(e) => setForm({ ...form, organisationId: e.target.value })}>
                  {access.fieldOrgs.map((o) => <option key={o} value={o}>{orgName(o)}</option>)}
                </Select>
              )}
              <div className="grid gap-4 sm:grid-cols-2">
                <Input type="date" label={t('common.date')} required value={form.date} max={today()} onChange={(e) => setForm({ ...form, date: e.target.value })} />
                <Select label={t('common.district')} value={form.districtId} onChange={(e) => setForm({ ...form, districtId: e.target.value })}>
                  <option value="" />
                  {districts.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                </Select>
                <Select label={t('common.sex')} required value={form.sex} onChange={(e) => setForm({ ...form, sex: e.target.value })}>
                  <option value="" />
                  {SEXES.map((s) => <option key={s} value={s}>{t(`sex.${s}`)}</option>)}
                </Select>
                <Select label={t('common.age')} required value={form.ageBand} onChange={(e) => setForm({ ...form, ageBand: e.target.value })}>
                  <option value="" />
                  {AGE_BANDS.map((a) => <option key={a} value={a}>{t(`age.${a}`)}</option>)}
                </Select>
              </div>
            </Card>
            <Card className="space-y-3">
              <h3 className="font-medium text-stone-800">{t('engagement.servicesNamed')}</h3>
              <div className="grid gap-2 sm:grid-cols-2">
                {list.filter((p) => p.active).map((p) => (
                  <label key={p.id} className="flex items-center gap-2 text-sm">
                    <input type="checkbox" checked={!!named[p.id]} onChange={(e) => setNamed({ ...named, [p.id]: e.target.checked })} />
                    {p.name} <span className="text-stone-400">({t(`service.${p.type}`)})</span>
                  </label>
                ))}
              </div>
              {other.map((o, i) => (
                <div key={i} className="grid gap-2 sm:grid-cols-[1fr_auto] items-end">
                  <Input label={t('engagement.otherService')} value={o.name} maxLength={200}
                    onChange={(e) => setOther(other.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} />
                  <label className="flex items-center gap-2 text-sm pb-2">
                    <input type="checkbox" checked={o.correct} onChange={(e) => setOther(other.map((x, j) => (j === i ? { ...x, correct: e.target.checked } : x)))} />
                    {t('engagement.correct')}
                  </label>
                </div>
              ))}
              <Button type="button" size="sm" variant="secondary" onClick={() => setOther([...other, { name: '', correct: true }])}>{t('engagement.addOtherService')}</Button>
              <label className="flex items-start gap-2 text-sm">
                <input type="checkbox" className="mt-1" checked={form.canExplain} onChange={(e) => setForm({ ...form, canExplain: e.target.checked })} />
                <span>{t('engagement.canExplain')}</span>
              </label>
              <p className="text-sm text-stone-600">
                {correct >= 3 && form.canExplain ? t('engagement.willPass', { n: correct }) : t('engagement.willNotPass', { n: correct })}
              </p>
            </Card>
            <div className="flex gap-2">
              <Button type="submit" loading={saving} disabled={!form.sex || !form.ageBand || !form.date}>{t('engagement.saveNext')}</Button>
              <Button type="button" variant="ghost" onClick={() => navigate('/sawasawa/engagement')}>{t('common.done')}</Button>
            </div>
          </form>
        )}
      </Loadable>
    </>
  );
}
