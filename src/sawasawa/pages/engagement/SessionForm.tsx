import React from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Plus, Trash2 } from 'lucide-react';
import { Button, Card, Input, Select, Textarea } from '../../../components/ui';
import { toast } from '../../../lib/toast';
import { reportError } from '../../../lib/errorReporting';
import { useFormDraft } from '../../../hooks/useFormDraft';
import { isNetworkError } from '../../../lib/networkErrors';
import { useSsc } from '../../SscContext';
import { cachedList } from '../../offline/cached';
import { useSync } from '../../offline/SyncContext';
import type { SessionPayload } from '../../offline/senders';
import { addAttendees, addFacilitators, createSession, listChampions, listEntities, listGuides } from '../../data/api';
import { AGE_BANDS, SEXES } from '../../data/types';
import { Loadable, PageHeader, errorText, today, useLoad, useUnsavedWarning } from '../../ui';

interface Attendee { full_name: string; sex: string; age_band: string }
interface SessionDraft {
  organisationId: string; date: string; districtId: string; location: string; guideId: string; notes: string;
  mode: 'headcount' | 'named'; counts: Record<string, number>; attendees: Attendee[];
  facilitators: string[]; entityId: string; independent: boolean;
}

const cellKey = (sex: string, age: string) => `${sex}|${age}`;

/** A community dialogue: headcount by sex and age, or a named list (brief §2.4). */
export default function SessionForm() {
  const { t } = useTranslation('sawasawa');
  const navigate = useNavigate();
  const { userId, access, champion, districts, orgName } = useSsc();
  const { save, online } = useSync();
  const blank: SessionDraft = {
    organisationId: champion?.organisation_id ?? access.fieldOrgs[0] ?? '', date: today(), districtId: champion?.district_id ?? '',
    location: '', guideId: '', notes: '', mode: 'headcount', counts: {}, attendees: [], facilitators: [], entityId: '', independent: false,
  };
  const { loadDraft, saveDraft, clearDraft } = useFormDraft('sawasawa-session', blank);
  const [form, setForm] = React.useState<SessionDraft>(() => loadDraft() ?? blank);
  const [dirty, setDirty] = React.useState(false);
  const [saving, setSaving] = React.useState(false);
  useUnsavedWarning(dirty);

  const state = useLoad(async () => {
    // Kept for use offline; champions as names only.
    const [guides, champions, entities] = await Promise.all([
      cachedList(userId, 'guides', listGuides),
      cachedList(userId, 'championNames', async () =>
        (await listChampions()).map((c) => ({ id: c.id, full_name: c.full_name, organisation_id: c.organisation_id }))),
      cachedList(userId, 'entities', listEntities),
    ]);
    return { guides, champions, entities };
  }, []);

  const update = (patch: Partial<SessionDraft>) => {
    setForm((f) => {
      const next = { ...f, ...patch };
      saveDraft(next);
      return next;
    });
    setDirty(true);
  };

  const total = form.mode === 'headcount'
    ? Object.values(form.counts).reduce((s, n) => s + (Number(n) || 0), 0)
    : form.attendees.length;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    const facilitators = form.facilitators.filter((f) => f !== champion?.id);
    try {
      if (form.mode === 'headcount') {
        // Headcounts can be saved with no connection (offline/queue.ts).
        const id = crypto.randomUUID();
        const payload: SessionPayload = {
          session: {
            id, organisation_id: form.organisationId, session_date: form.date, district_id: form.districtId || null,
            location: form.location || null, dialogue_guide_id: form.guideId || null, notes: form.notes || null,
            entity_id: form.entityId || null, independent_activity: form.independent,
          },
          headcounts: Object.entries(form.counts).filter(([, n]) => Number(n) > 0)
            .map(([k, n]) => ({ sex: k.split('|')[0], age_band: k.split('|')[1], count: Number(n) })),
          facilitatorIds: facilitators,
        };
        const outcome = await save('session', payload as unknown as Record<string, unknown>, id);
        clearDraft();
        setDirty(false);
        toast.success(outcome === 'queued' ? t('offline.savedOnPhone') : t('engagement.sessionSaved'));
        navigate('/sawasawa/engagement');
        return;
      }
      // A list of names is never kept on the phone: it needs a connection.
      if (!navigator.onLine) {
        toast.error(t('offline.namedNeedsConnection'));
        return;
      }
      const { id } = await createSession({
        organisation_id: form.organisationId, session_date: form.date, district_id: form.districtId || null,
        location: form.location || null, dialogue_guide_id: form.guideId || null, notes: form.notes || null,
        attendance_mode: form.mode, entity_id: form.entityId || null, independent_activity: form.independent,
      });
      const rows = form.attendees.filter((a) => a.full_name.trim()).map((a) => ({ session_id: id, ...a, full_name: a.full_name.trim() }));
      if (rows.length) await addAttendees(rows);
      if (facilitators.length) await addFacilitators(facilitators.map((champion_id) => ({ session_id: id, champion_id })));
      clearDraft();
      setDirty(false);
      toast.success(t('engagement.sessionSaved'));
      navigate('/sawasawa/engagement');
    } catch (err) {
      if (isNetworkError(err)) {
        toast.error(t('offline.namedNeedsConnection'));
      } else {
        reportError(err, { context: 'sawasawa:createSession' });
        toast.error(errorText(err, t('common.saveFailed')));
      }
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <PageHeader title={t('engagement.add.sessions')} />
      <Loadable state={state}>
        {(d) => (
          <form onSubmit={submit} className="space-y-4 max-w-3xl">
            <Card className="space-y-4">
              {access.fieldOrgs.length > 1 && (
                <Select label={t('common.organisation')} value={form.organisationId} onChange={(e) => update({ organisationId: e.target.value })}>
                  {access.fieldOrgs.map((o) => <option key={o} value={o}>{orgName(o)}</option>)}
                </Select>
              )}
              <div className="grid gap-4 sm:grid-cols-3">
                <Input type="date" label={t('common.date')} required value={form.date} max={today()} onChange={(e) => update({ date: e.target.value })} />
                <Select label={t('common.district')} value={form.districtId} onChange={(e) => update({ districtId: e.target.value })}>
                  <option value="" />
                  {districts.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                </Select>
                <Input label={t('cases.location')} value={form.location} maxLength={200} onChange={(e) => update({ location: e.target.value })} />
              </div>
              <Select label={t('engagement.guide')} value={form.guideId} onChange={(e) => update({ guideId: e.target.value })}>
                <option value="" />
                {d.guides.map((g) => <option key={g.id} value={g.id}>{g.title}</option>)}
              </Select>
              <fieldset>
                <legend className="text-sm font-medium text-stone-700 mb-1">{t('engagement.facilitators')}</legend>
                <div className="flex flex-wrap gap-3">
                  {d.champions.filter((c) => c.organisation_id === form.organisationId && c.id !== champion?.id).map((c) => (
                    <label key={c.id} className="flex items-center gap-2 text-sm">
                      <input type="checkbox" checked={form.facilitators.includes(c.id)}
                        onChange={(e) => update({ facilitators: e.target.checked ? [...form.facilitators, c.id] : form.facilitators.filter((x) => x !== c.id) })} />
                      {c.full_name}
                    </label>
                  ))}
                </div>
              </fieldset>
            </Card>

            <Card className="space-y-4">
              <Select label={t('engagement.attendance')} value={form.mode} onChange={(e) => update({ mode: e.target.value as 'headcount' | 'named' })}>
                <option value="headcount">{t('engagement.mode.headcount')}</option>
                <option value="named">{t('engagement.mode.named')}</option>
              </Select>
              {!online && form.mode === 'named' && <p className="text-sm text-amber-800">{t('offline.namedNeedsConnection')}</p>}
              {form.mode === 'headcount' ? (
                <div className="overflow-x-auto">
                  <table className="text-sm">
                    <thead>
                      <tr><th />{SEXES.map((s) => <th key={s} className="px-1 font-medium text-stone-600">{t(`sex.${s}`)}</th>)}</tr>
                    </thead>
                    <tbody>
                      {AGE_BANDS.map((a) => (
                        <tr key={a}>
                          <th className="pr-2 text-left font-medium text-stone-600 whitespace-nowrap">{t(`age.${a}`)}</th>
                          {SEXES.map((s) => (
                            <td key={s} className="p-1">
                              <input type="number" min={0} max={10000} inputMode="numeric" aria-label={`${t(`sex.${s}`)} ${t(`age.${a}`)}`}
                                className="w-16 rounded border border-stone-300 px-2 py-1"
                                value={form.counts[cellKey(s, a)] ?? ''}
                                onChange={(e) => update({ counts: { ...form.counts, [cellKey(s, a)]: Math.max(0, Number(e.target.value) || 0) } })} />
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div className="space-y-2">
                  {form.attendees.map((a, i) => (
                    <div key={i} className="grid gap-2 sm:grid-cols-[1fr_10rem_10rem_auto] items-end">
                      <Input label={t('engagement.attendeeName')} value={a.full_name} maxLength={200}
                        onChange={(e) => update({ attendees: form.attendees.map((x, j) => (j === i ? { ...x, full_name: e.target.value } : x)) })} />
                      <Select label={t('common.sex')} value={a.sex}
                        onChange={(e) => update({ attendees: form.attendees.map((x, j) => (j === i ? { ...x, sex: e.target.value } : x)) })}>
                        {SEXES.map((s) => <option key={s} value={s}>{t(`sex.${s}`)}</option>)}
                      </Select>
                      <Select label={t('common.age')} value={a.age_band}
                        onChange={(e) => update({ attendees: form.attendees.map((x, j) => (j === i ? { ...x, age_band: e.target.value } : x)) })}>
                        {AGE_BANDS.map((x) => <option key={x} value={x}>{t(`age.${x}`)}</option>)}
                      </Select>
                      <Button type="button" variant="ghost" aria-label={t('common.remove')} onClick={() => update({ attendees: form.attendees.filter((_, j) => j !== i) })}>
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </div>
                  ))}
                  <Button type="button" size="sm" variant="secondary"
                    onClick={() => update({ attendees: [...form.attendees, { full_name: '', sex: 'female', age_band: '20_24' }] })}>
                    <Plus className="h-4 w-4" />{t('engagement.addAttendee')}
                  </Button>
                </div>
              )}
              <p className="text-sm text-stone-600">{t('engagement.total', { n: total })}</p>
            </Card>

            <Card className="space-y-4">
              <Select label={t('sustainability.entity')} value={form.entityId} onChange={(e) => update({ entityId: e.target.value })}>
                <option value="">{t('common.none')}</option>
                {d.entities.filter((x) => x.organisation_id === form.organisationId).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
              </Select>
              <label className="flex items-start gap-2 text-sm">
                <input type="checkbox" className="mt-1" checked={form.independent} onChange={(e) => update({ independent: e.target.checked })} />
                <span>{t('engagement.independentHelp')}</span>
              </label>
              <Textarea label={t('engagement.notes')} value={form.notes} maxLength={2000} onChange={(e) => update({ notes: e.target.value })} />
            </Card>

            <div className="flex gap-2">
              <Button type="submit" loading={saving} disabled={!form.date || !form.organisationId || total === 0}>{t('common.save')}</Button>
              <Button type="button" variant="ghost" onClick={() => {
                if (dirty && !window.confirm(t('common.discardConfirm'))) return;
                clearDraft();
                setDirty(false);
                navigate('/sawasawa/engagement');
              }}>{t('common.cancel')}</Button>
            </div>
          </form>
        )}
      </Loadable>
    </>
  );
}
