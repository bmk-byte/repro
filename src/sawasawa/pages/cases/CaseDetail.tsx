import React from 'react';
import { Link, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { CheckCircle2, Circle, Eye, EyeOff } from 'lucide-react';
import { Badge, Button, Input, Select, Textarea } from '../../../components/ui';
import FileAttachments from '../../../core/files/FileAttachments';
import { toast } from '../../../lib/toast';
import { reportError } from '../../../lib/errorReporting';
import { useSsc } from '../../SscContext';
import {
  addCaseEvent, addReferral, caseCompleteness, caseEvents, caseReferrals, getCase, getSetting, listCaseTypes,
  listChampions, listProviders, readSurvivor, updateCase, updateReferral,
} from '../../data/api';
import { DEFAULT_STOP_TYPES, nextStatuses } from '../../data/logic';
import { FEEDBACK_STATUSES, RESPONSE_TYPES, SERVICE_TYPES, type CaseStatus, type SscCase } from '../../data/types';
import { Loadable, PageHeader, Section, Table, errorText, formatDate, formatDateTime, toLocalInput, today, useLoad } from '../../ui';
import { ClockBadge } from '../HomePage';

function SurvivorPanel({ c }: { c: SscCase }) {
  const { t } = useTranslation('sawasawa');
  const [shown, setShown] = React.useState<{ name: string; contact: string | null } | null>(null);
  const [loading, setLoading] = React.useState(false);
  // Hide again after two minutes, and whenever the page is left.
  React.useEffect(() => {
    if (!shown) return;
    const timer = window.setTimeout(() => setShown(null), 120_000);
    return () => window.clearTimeout(timer);
  }, [shown]);

  async function reveal() {
    setLoading(true);
    try {
      const s = await readSurvivor(c.id);
      setShown({ name: s.name, contact: s.contact });
    } catch (err) {
      reportError(err, { context: 'sawasawa:readSurvivor' });
      toast.error(t('cases.survivorReadFailed'));
    } finally {
      setLoading(false);
    }
  }

  return (
    <Section title={t('cases.survivor')}>
      <p className="font-mono text-sm mb-2">{c.survivor_pseudonym_id}</p>
      {shown ? (
        <div className="rounded border border-amber-200 bg-amber-50 p-3 text-sm space-y-1">
          <div><span className="text-stone-500">{t('cases.survivorName')}:</span> {shown.name}</div>
          <div><span className="text-stone-500">{t('cases.survivorContact')}:</span> {shown.contact ?? '—'}</div>
          <Button size="sm" variant="ghost" onClick={() => setShown(null)}><EyeOff className="h-4 w-4" />{t('cases.hide')}</Button>
        </div>
      ) : (
        <Button size="sm" variant="secondary" loading={loading} onClick={reveal}><Eye className="h-4 w-4" />{t('cases.reveal')}</Button>
      )}
      <p className="text-xs text-stone-500 mt-2">{t('cases.revealLogged')}</p>
    </Section>
  );
}

export default function CaseDetail() {
  const { id = '' } = useParams();
  const { t, i18n } = useTranslation('sawasawa');
  const { access, champion, orgName, districtName } = useSsc();
  const state = useLoad(async () => {
    const c = await getCase(id);
    if (!c) return null;
    const [events, referrals, completeness, types, providers, champions, stopTypes] = await Promise.all([
      caseEvents(id), caseReferrals(id), caseCompleteness(id), listCaseTypes(), listProviders(), listChampions(),
      getSetting<string[]>('rr_stop_types', DEFAULT_STOP_TYPES),
    ]);
    return { c, events, referrals, completeness, types, providers, champions, stopTypes };
  }, [id]);

  const [busy, setBusy] = React.useState(false);
  const [nextStatus, setNextStatus] = React.useState('');
  const [responseAt, setResponseAt] = React.useState(toLocalInput(new Date()));
  const [responseType, setResponseType] = React.useState('');
  const [note, setNote] = React.useState('');
  const [noteType, setNoteType] = React.useState<'follow_up' | 'note'>('follow_up');
  const [ref, setRef] = React.useState({ service_type: '', provider_id: '', referral_date: today() });

  const run = async (fn: () => Promise<unknown>, ok: string) => {
    setBusy(true);
    try {
      await fn();
      toast.success(ok);
      state.reload();
    } catch (err) {
      reportError(err, { context: 'sawasawa:caseDetail' });
      toast.error(errorText(err, t('common.saveFailed')));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Loadable state={state}>
      {(d) => {
        if (!d) return <p className="text-stone-500">{t('cases.notFound')}</p>;
        const { c } = d;
        const canWrite = access.supervisedOrgs.includes(c.organisation_id) || (champion?.id === c.handling_champion_id && access.sscOrgs.includes(c.organisation_id));
        const isSupervisor = access.supervisedOrgs.includes(c.organisation_id);
        const options = nextStatuses(c);
        const needsResponse = nextStatus === 'responded' && !c.first_response_at;
        const champions = new Map(d.champions.map((x) => [x.id, x.full_name]));
        const providers = new Map(d.providers.map((p) => [p.id, p.name]));
        const checklist: [string, boolean][] = d.completeness ? [
          [t('cases.check.documented'), d.completeness.documented],
          [t('cases.check.referral'), d.completeness.has_referral],
          [t('cases.check.followUp'), d.completeness.has_follow_up],
          [t('cases.check.closed'), d.completeness.closed_or_filed],
        ] : [];

        return (
          <>
            <PageHeader
              title={c.case_number}
              description={`${d.types.find((x) => x.id === c.case_type_id)?.label ?? ''} · ${orgName(c.organisation_id)}`}
              actions={<Link to="/sawasawa/cases"><Button variant="ghost">{t('common.back')}</Button></Link>}
            />
            <div className="grid gap-4 lg:grid-cols-3">
              <div className="lg:col-span-2">
                <Section title={t('cases.details')} actions={<ClockBadge c={c} stopTypes={d.stopTypes} />}>
                  <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
                    <dt className="text-stone-500">{t('cases.status')}</dt><dd>{t(`status.${c.status}`)}</dd>
                    <dt className="text-stone-500">{t('cases.identifiedAt')}</dt><dd>{formatDateTime(c.identified_at, i18n.language)}</dd>
                    {c.backdate_reason && (<><dt className="text-stone-500">{t('cases.backdateReason')}</dt><dd>{c.backdate_reason}</dd></>)}
                    <dt className="text-stone-500">{t('cases.documentedAt')}</dt><dd>{formatDateTime(c.documented_at, i18n.language)}</dd>
                    <dt className="text-stone-500">{t('cases.firstResponse')}</dt>
                    <dd>{c.first_response_at ? `${formatDateTime(c.first_response_at, i18n.language)} · ${t(`response.${c.first_response_type}`)}` : '—'}</dd>
                    <dt className="text-stone-500">{t('cases.firstService')}</dt><dd>{formatDateTime(c.first_service_at, i18n.language)}</dd>
                    <dt className="text-stone-500">{t('cases.survivorSex')}</dt><dd>{t(`sex.${c.survivor_sex}`)}</dd>
                    <dt className="text-stone-500">{t('cases.survivorAge')}</dt><dd>{t(`age.${c.survivor_age_band}`)}</dd>
                    <dt className="text-stone-500">{t('common.district')}</dt><dd>{districtName(c.district_id)}{c.location ? ` · ${c.location}` : ''}</dd>
                    <dt className="text-stone-500">{t('cases.handler')}</dt><dd>{champions.get(c.handling_champion_id) ?? '—'}</dd>
                  </dl>
                </Section>

                {canWrite && options.length > 0 && (
                  <Section title={t('cases.updateStatus')}>
                    <div className="grid gap-3 sm:grid-cols-3 items-end">
                      <Select label={t('cases.nextStatus')} value={nextStatus} onChange={(e) => setNextStatus(e.target.value)}>
                        <option value="" />
                        {options.map((s) => <option key={s} value={s}>{t(`status.${s}`)}</option>)}
                      </Select>
                      {needsResponse && (
                        <>
                          <Input type="datetime-local" label={t('cases.firstResponseAt')} value={responseAt} max={toLocalInput(new Date())}
                            onChange={(e) => setResponseAt(e.target.value)} />
                          <Select label={t('cases.firstResponseType')} value={responseType} onChange={(e) => setResponseType(e.target.value)}>
                            <option value="" />
                            {RESPONSE_TYPES.map((r) => <option key={r} value={r}>{t(`response.${r}`)}</option>)}
                          </Select>
                        </>
                      )}
                    </div>
                    <Button className="mt-3" loading={busy} disabled={!nextStatus || (needsResponse && (!responseType || !responseAt))}
                      onClick={() => run(() => updateCase(c.id, {
                        status: nextStatus as CaseStatus,
                        ...(needsResponse ? { first_response_at: new Date(responseAt).toISOString(), first_response_type: responseType } : {}),
                      }).then(() => setNextStatus('')), t('cases.statusSaved'))}>
                      {t('common.save')}
                    </Button>
                  </Section>
                )}

                {isSupervisor && !['closed', 'filed'].includes(c.status) && (
                  <Section title={t('cases.reassign')}>
                    <Select label={t('cases.handler')} value={c.handling_champion_id}
                      onChange={(e) => run(() => updateCase(c.id, { handling_champion_id: e.target.value }), t('cases.reassigned'))}>
                      {d.champions.filter((x) => x.organisation_id === c.organisation_id).map((x) => <option key={x.id} value={x.id}>{x.full_name}</option>)}
                    </Select>
                  </Section>
                )}

                <Section title={t('cases.referrals')}>
                  <Table
                    empty={t('cases.noReferrals')}
                    head={[t('cases.serviceType'), t('cases.provider'), t('cases.referralDate'), t('cases.feedback')]}
                    rows={d.referrals.map((r) => [
                      t(`service.${r.service_type}`),
                      r.provider_id ? providers.get(r.provider_id) ?? '—' : '—',
                      formatDate(r.referral_date, i18n.language),
                      canWrite && r.feedback_status === 'pending' ? (
                        <Select key="f" label={t('cases.feedback')} value={r.feedback_status}
                          onChange={(e) => run(() => updateReferral(r.id, {
                            feedback_status: e.target.value,
                            service_received_on: e.target.value === 'received_service' ? today() : null,
                          }), t('common.saved'))}>
                          {FEEDBACK_STATUSES.map((f) => <option key={f} value={f}>{t(`feedback.${f}`)}</option>)}
                        </Select>
                      ) : `${t(`feedback.${r.feedback_status}`)}${r.service_received_on ? ` · ${formatDate(r.service_received_on, i18n.language)}` : ''}`,
                    ])}
                  />
                  {canWrite && (
                    <div className="grid gap-3 sm:grid-cols-4 items-end mt-4">
                      <Select label={t('cases.serviceType')} value={ref.service_type} onChange={(e) => setRef({ ...ref, service_type: e.target.value, provider_id: '' })}>
                        <option value="" />
                        {SERVICE_TYPES.map((s) => <option key={s} value={s}>{t(`service.${s}`)}</option>)}
                      </Select>
                      <Select label={t('cases.provider')} value={ref.provider_id} onChange={(e) => setRef({ ...ref, provider_id: e.target.value })}>
                        <option value="" />
                        {d.providers.filter((p) => p.active && (!ref.service_type || p.type === ref.service_type)).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                      </Select>
                      <Input type="date" label={t('cases.referralDate')} value={ref.referral_date} max={today()} onChange={(e) => setRef({ ...ref, referral_date: e.target.value })} />
                      <Button loading={busy} disabled={!ref.service_type || !ref.referral_date}
                        onClick={() => run(() => addReferral({ case_id: c.id, service_type: ref.service_type, provider_id: ref.provider_id || null, referral_date: ref.referral_date })
                          .then(() => setRef({ service_type: '', provider_id: '', referral_date: today() })), t('cases.referralAdded'))}>
                        {t('cases.addReferral')}
                      </Button>
                    </div>
                  )}
                </Section>

                <Section title={t('cases.timeline')}>
                  <ol className="space-y-2 text-sm">
                    {d.events.map((e) => (
                      <li key={e.id} className="flex gap-3">
                        <span className="text-stone-400 whitespace-nowrap">{formatDateTime(e.occurred_at, i18n.language)}</span>
                        <span>
                          {e.event_type === 'status_change' || e.event_type === 'created'
                            ? t('cases.event.status', { status: t(`status.${e.to_status}`) })
                            : t(`cases.event.${e.event_type}`)}
                          {e.note ? <span className="block text-stone-600">{e.note}</span> : null}
                        </span>
                      </li>
                    ))}
                  </ol>
                  {canWrite && (
                    <div className="mt-4 space-y-2">
                      <Select label={t('cases.entryType')} value={noteType} onChange={(e) => setNoteType(e.target.value as 'follow_up' | 'note')}>
                        <option value="follow_up">{t('cases.event.follow_up')}</option>
                        <option value="note">{t('cases.event.note')}</option>
                      </Select>
                      <Textarea label={t('cases.noteText')} helperText={t('cases.noteHelp')} value={note} maxLength={1000} onChange={(e) => setNote(e.target.value)} />
                      <Button size="sm" loading={busy} disabled={noteType === 'note' && !note.trim()}
                        onClick={() => run(() => addCaseEvent(c.id, noteType, note.trim()).then(() => setNote('')), t('common.saved'))}>
                        {t('cases.addEntry')}
                      </Button>
                    </div>
                  )}
                </Section>
              </div>

              <div>
                {canWrite && <SurvivorPanel c={c} />}
                <Section title={t('cases.checklist')}>
                  <ul className="space-y-2 text-sm">
                    {checklist.map(([label, ok]) => (
                      <li key={label} className="flex items-center gap-2">
                        {ok ? <CheckCircle2 className="h-4 w-4 text-success" /> : <Circle className="h-4 w-4 text-stone-300" />}
                        {label}
                      </li>
                    ))}
                  </ul>
                  {d.completeness?.complete && <Badge tone="success" className="mt-3">{t('cases.complete')}</Badge>}
                </Section>
                {canWrite && (
                  <Section title={t('cases.documents')}>
                    <p className="text-xs text-stone-500 mb-2">{t('cases.documentsHelp')}</p>
                    <FileAttachments module="sawasawa" organisationId={c.organisation_id} entityType="case" entityId={c.id} />
                  </Section>
                )}
              </div>
            </div>
          </>
        );
      }}
    </Loadable>
  );
}
