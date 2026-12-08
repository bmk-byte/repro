import React from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Button, Card, Input, Select, Textarea } from '../../../components/ui';
import FileAttachments from '../../../core/files/FileAttachments';
import { toast } from '../../../lib/toast';
import { reportError } from '../../../lib/errorReporting';
import { useFormDraft } from '../../../hooks/useFormDraft';
import { useSsc } from '../../SscContext';
import { cachedList } from '../../offline/cached';
import { useSync } from '../../offline/SyncContext';
import type { MeetingPayload } from '../../offline/senders';
import { listEntities } from '../../data/api';
import { ACTOR_TYPES } from '../../data/types';
import { Loadable, PageHeader, errorText, today, useLoad, useUnsavedWarning } from '../../ui';

interface MeetingDraft {
  organisationId: string; date: string; districtId: string; title: string; actors: string[];
  actionPoints: string; entityId: string; independent: boolean;
}

/**
 * A coordination meeting. It counts towards SSC-O3-3 only once minutes are
 * attached or action points are recorded (brief §2.4).
 */
export default function MeetingForm() {
  const { t } = useTranslation('sawasawa');
  const navigate = useNavigate();
  const { userId, access, champion, districts, orgName } = useSsc();
  const { save } = useSync();
  const blank: MeetingDraft = {
    organisationId: champion?.organisation_id ?? access.fieldOrgs[0] ?? '', date: today(), districtId: champion?.district_id ?? '',
    title: '', actors: [], actionPoints: '', entityId: '', independent: false,
  };
  const { loadDraft, saveDraft, clearDraft } = useFormDraft('sawasawa-meeting', blank);
  const [form, setForm] = React.useState<MeetingDraft>(() => loadDraft() ?? blank);
  const [dirty, setDirty] = React.useState(false);
  const [saving, setSaving] = React.useState(false);
  const [savedId, setSavedId] = React.useState<string | null>(null);
  useUnsavedWarning(dirty);
  const entities = useLoad(() => cachedList(userId, 'entities', listEntities), [userId]);

  const update = (patch: Partial<MeetingDraft>) => {
    setForm((f) => {
      const next = { ...f, ...patch };
      saveDraft(next);
      return next;
    });
    setDirty(true);
  };

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      const id = crypto.randomUUID();
      const payload: MeetingPayload = {
        meeting: {
          id, organisation_id: form.organisationId, meeting_date: form.date, district_id: form.districtId || null,
          title: form.title || null, actor_types: form.actors, action_points: form.actionPoints || null,
          entity_id: form.entityId || null, independent_activity: form.independent,
        },
      };
      const outcome = await save('meeting', payload as unknown as Record<string, unknown>, id);
      clearDraft();
      setDirty(false);
      if (outcome === 'queued') {
        // Minutes are files: they can be attached from the meeting once it has been sent.
        toast.success(t('offline.savedOnPhoneMinutes'));
        navigate('/sawasawa/engagement');
        return;
      }
      setSavedId(id);
      toast.success(t('engagement.meetingSaved'));
    } catch (err) {
      reportError(err, { context: 'sawasawa:createMeeting' });
      toast.error(errorText(err, t('common.saveFailed')));
    } finally {
      setSaving(false);
    }
  }

  if (savedId) {
    return (
      <>
        <PageHeader title={t('engagement.minutes')} description={t('engagement.minutesHelp')} />
        <Card className="max-w-2xl">
          <FileAttachments module="sawasawa" organisationId={form.organisationId} entityType="meeting" entityId={savedId} />
          <Button className="mt-4" onClick={() => navigate('/sawasawa/engagement')}>{t('common.done')}</Button>
        </Card>
      </>
    );
  }

  return (
    <>
      <PageHeader title={t('engagement.add.meetings')} />
      <Loadable state={entities}>
        {(list) => (
          <form onSubmit={submit} className="space-y-4 max-w-2xl">
            <Card className="space-y-4">
              {access.fieldOrgs.length > 1 && (
                <Select label={t('common.organisation')} value={form.organisationId} onChange={(e) => update({ organisationId: e.target.value })}>
                  {access.fieldOrgs.map((o) => <option key={o} value={o}>{orgName(o)}</option>)}
                </Select>
              )}
              <Input label={t('engagement.meetingTitle')} value={form.title} maxLength={200} onChange={(e) => update({ title: e.target.value })} />
              <div className="grid gap-4 sm:grid-cols-2">
                <Input type="date" label={t('common.date')} required value={form.date} max={today()} onChange={(e) => update({ date: e.target.value })} />
                <Select label={t('common.district')} value={form.districtId} onChange={(e) => update({ districtId: e.target.value })}>
                  <option value="" />
                  {districts.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                </Select>
              </div>
              <fieldset>
                <legend className="text-sm font-medium text-stone-700 mb-1">{t('engagement.actors')}</legend>
                <div className="grid gap-2 sm:grid-cols-2">
                  {ACTOR_TYPES.map((a) => (
                    <label key={a} className="flex items-center gap-2 text-sm">
                      <input type="checkbox" checked={form.actors.includes(a)}
                        onChange={(e) => update({ actors: e.target.checked ? [...form.actors, a] : form.actors.filter((x) => x !== a) })} />
                      {t(`actor.${a}`)}
                    </label>
                  ))}
                </div>
              </fieldset>
              <Textarea label={t('engagement.actionPoints')} helperText={t('engagement.actionPointsHelp')} value={form.actionPoints} maxLength={4000}
                onChange={(e) => update({ actionPoints: e.target.value })} />
              <Select label={t('sustainability.entity')} value={form.entityId} onChange={(e) => update({ entityId: e.target.value })}>
                <option value="">{t('common.none')}</option>
                {list.filter((x) => x.organisation_id === form.organisationId).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
              </Select>
              <label className="flex items-start gap-2 text-sm">
                <input type="checkbox" className="mt-1" checked={form.independent} onChange={(e) => update({ independent: e.target.checked })} />
                <span>{t('engagement.independentHelp')}</span>
              </label>
            </Card>
            <div className="flex gap-2">
              <Button type="submit" loading={saving} disabled={!form.date || form.actors.length === 0}>{t('common.save')}</Button>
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
