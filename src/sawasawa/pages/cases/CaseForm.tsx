import React from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { ShieldCheck } from 'lucide-react';
import { Button, Card, Input, Select, Textarea } from '../../../components/ui';
import { toast } from '../../../lib/toast';
import { reportError } from '../../../lib/errorReporting';
import { useFormDraft } from '../../../hooks/useFormDraft';
import { useSsc } from '../../SscContext';
import { createCase, createSurvivor, getSetting, listCaseTypes, listChampions } from '../../data/api';
import { isFuture, needsBackdateReason } from '../../data/logic';
import { AGE_BANDS, SEXES } from '../../data/types';
import { Loadable, PageHeader, errorText, toLocalInput, useLoad, useUnsavedWarning } from '../../ui';

/** Everything on the form EXCEPT survivor identity, which is never saved as a draft. */
interface CaseDraft {
  organisationId: string;
  championId: string;
  caseTypeId: string;
  sex: string;
  ageBand: string;
  districtId: string;
  location: string;
  identifiedAt: string;
  backdateReason: string;
}

export default function CaseForm() {
  const { t } = useTranslation('sawasawa');
  const navigate = useNavigate();
  const { access, champion, districts, orgName } = useSsc();
  const defaultOrg = champion?.organisation_id ?? access.fieldOrgs[0] ?? '';
  const blank: CaseDraft = {
    organisationId: defaultOrg, championId: champion?.id ?? '', caseTypeId: '', sex: '', ageBand: '',
    districtId: champion?.district_id ?? '', location: '', identifiedAt: toLocalInput(new Date()), backdateReason: '',
  };
  const { loadDraft, saveDraft, clearDraft } = useFormDraft('sawasawa-case', blank);
  const [form, setForm] = React.useState<CaseDraft>(() => loadDraft() ?? blank);
  // Survivor identity: kept in memory only.
  const [survivorName, setSurvivorName] = React.useState('');
  const [survivorContact, setSurvivorContact] = React.useState('');
  const [pseudonym, setPseudonym] = React.useState<string | null>(null);
  const [saving, setSaving] = React.useState(false);
  const [dirty, setDirty] = React.useState(false);
  useUnsavedWarning(dirty);

  const state = useLoad(async () => {
    const [types, champions, grace] = await Promise.all([listCaseTypes(), listChampions(), getSetting<number>('backdate_grace_hours', 24)]);
    return { types: types.filter((x) => x.active), champions, grace: Number(grace) || 24 };
  }, []);

  React.useEffect(() => {
    if (!form.championId && champion) setForm((f) => ({ ...f, championId: champion.id, organisationId: f.organisationId || champion.organisation_id }));
  }, [champion, form.championId]);

  const set = <K extends keyof CaseDraft>(k: K, v: CaseDraft[K]) => {
    setForm((f) => {
      const next = { ...f, [k]: v };
      saveDraft(next);
      return next;
    });
    setDirty(true);
  };

  const identifiedAt = form.identifiedAt ? new Date(form.identifiedAt) : null;
  const grace = state.data?.grace ?? 24;
  const backdated = identifiedAt ? needsBackdateReason(identifiedAt, new Date(), grace) : false;
  const future = identifiedAt ? isFuture(identifiedAt, new Date()) : false;
  const isSupervisor = access.supervisedOrgs.includes(form.organisationId);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!identifiedAt || future || (backdated && form.backdateReason.trim().length < 5)) return;
    setSaving(true);
    try {
      // 1. Survivor identity, encrypted by the ssc-survivor function. Reused on retry.
      const p = pseudonym ?? (await createSurvivor(form.organisationId, survivorName, survivorContact || null));
      setPseudonym(p);
      // 2. The case, which only ever holds the pseudonym.
      const { id } = await createCase({
        survivor_pseudonym_id: p,
        organisation_id: form.organisationId,
        handling_champion_id: form.championId,
        case_type_id: form.caseTypeId,
        survivor_sex: form.sex as never,
        survivor_age_band: form.ageBand as never,
        district_id: form.districtId || null,
        location: form.location || null,
        identified_at: identifiedAt.toISOString(),
        backdate_reason: backdated ? form.backdateReason.trim() : null,
      });
      clearDraft();
      setDirty(false);
      setSurvivorName('');
      setSurvivorContact('');
      toast.success(t('cases.saved'));
      navigate(`/sawasawa/cases/${id}`);
    } catch (err) {
      reportError(err, { context: 'sawasawa:createCase' });
      toast.error(errorText(err, t('cases.saveFailed')));
    } finally {
      setSaving(false);
    }
  }

  function discard() {
    if (dirty && !window.confirm(t('common.discardConfirm'))) return;
    clearDraft();
    setDirty(false);
    navigate('/sawasawa/cases');
  }

  return (
    <>
      <PageHeader title={t('cases.new')} />
      <Loadable state={state}>
        {(d) => {
          const orgChampions = d.champions.filter((c) => c.organisation_id === form.organisationId);
          return (
            <form onSubmit={submit} className="space-y-4 max-w-2xl">
              <Card className="space-y-4">
                <div className="flex items-start gap-2 text-sm text-stone-600 bg-stone-50 rounded p-3">
                  <ShieldCheck className="h-4 w-4 mt-0.5 text-primary shrink-0" />
                  <span>{t('cases.survivorPrivacy')}</span>
                </div>
                <Input label={t('cases.survivorName')} required value={survivorName} maxLength={200} autoComplete="off"
                  onChange={(e) => { setSurvivorName(e.target.value); setDirty(true); }} disabled={pseudonym !== null} />
                <Input label={t('cases.survivorContact')} value={survivorContact} maxLength={200} autoComplete="off"
                  onChange={(e) => { setSurvivorContact(e.target.value); setDirty(true); }} disabled={pseudonym !== null} />
                <div className="grid gap-4 sm:grid-cols-2">
                  <Select label={t('cases.survivorSex')} required value={form.sex} onChange={(e) => set('sex', e.target.value)}>
                    <option value="" />
                    {SEXES.map((s) => <option key={s} value={s}>{t(`sex.${s}`)}</option>)}
                  </Select>
                  <Select label={t('cases.survivorAge')} required value={form.ageBand} onChange={(e) => set('ageBand', e.target.value)}>
                    <option value="" />
                    {AGE_BANDS.map((a) => <option key={a} value={a}>{t(`age.${a}`)}</option>)}
                  </Select>
                </div>
              </Card>

              <Card className="space-y-4">
                {access.fieldOrgs.length > 1 && (
                  <Select label={t('common.organisation')} required value={form.organisationId} disabled={pseudonym !== null}
                    onChange={(e) => set('organisationId', e.target.value)}>
                    {access.fieldOrgs.map((o) => <option key={o} value={o}>{orgName(o)}</option>)}
                  </Select>
                )}
                {isSupervisor ? (
                  <Select label={t('cases.handler')} required value={form.championId} onChange={(e) => set('championId', e.target.value)}>
                    <option value="" />
                    {orgChampions.map((c) => <option key={c.id} value={c.id}>{c.full_name}</option>)}
                  </Select>
                ) : null}
                <Select label={t('cases.type')} required value={form.caseTypeId} onChange={(e) => set('caseTypeId', e.target.value)}
                  helperText={d.types.some((x) => x.placeholder) ? t('cases.placeholderTypes') : undefined}>
                  <option value="" />
                  {d.types.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}
                </Select>
                <div className="grid gap-4 sm:grid-cols-2">
                  <Select label={t('common.district')} value={form.districtId} onChange={(e) => set('districtId', e.target.value)}>
                    <option value="" />
                    {districts.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                  </Select>
                  <Input label={t('cases.location')} value={form.location} maxLength={200} onChange={(e) => set('location', e.target.value)} />
                </div>
                <Input type="datetime-local" label={t('cases.identifiedAt')} required value={form.identifiedAt}
                  max={toLocalInput(new Date())} onChange={(e) => set('identifiedAt', e.target.value)}
                  helperText={t('cases.identifiedAtHelp')} error={future ? t('cases.future') : undefined} />
                {backdated && (
                  <Textarea label={t('cases.backdateReason')} required value={form.backdateReason} maxLength={500}
                    helperText={t('cases.backdateHelp', { hours: grace })} onChange={(e) => set('backdateReason', e.target.value)} />
                )}
              </Card>

              <div className="flex gap-2">
                <Button type="submit" loading={saving}
                  disabled={!survivorName.trim() || !form.caseTypeId || !form.sex || !form.ageBand || !form.championId || future}>
                  {t('common.save')}
                </Button>
                <Button type="button" variant="ghost" onClick={discard}>{t('common.cancel')}</Button>
              </div>
            </form>
          );
        }}
      </Loadable>
    </>
  );
}
