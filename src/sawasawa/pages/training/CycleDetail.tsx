import React from 'react';
import { Link, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Download } from 'lucide-react';
import { Badge, Button, Modal, Select, Textarea } from '../../../components/ui';
import { toast } from '../../../lib/toast';
import { reportError } from '../../../lib/errorReporting';
import { useSsc } from '../../SscContext';
import { useSync } from '../../offline/SyncContext';
import {
  cycleApplications, cycleAssessments, cycleAttendance, cycleCertifications, cycleParticipants, enrol, evaluateCertification,
  getCycle, listChampions, logExport, overrideCertification, saveCycle, setApplicationStatus,
} from '../../data/api';
import { cycleDays, meetsCertificationRule } from '../../data/logic';
import { CYCLE_STATUSES, type Certification } from '../../data/types';
import { Loadable, PageHeader, Section, Table, errorText, formatDate, useLoad } from '../../ui';
import { downloadCertificate } from './certificatePdf';

export default function CycleDetail() {
  const { id = '' } = useParams();
  const { t, i18n } = useTranslation('sawasawa');
  const { access, orgName } = useSsc();
  const state = useLoad(async () => {
    const cycle = await getCycle(id);
    if (!cycle) return null;
    const participants = await cycleParticipants(id);
    const ids = participants.map((p) => p.id);
    const [attendance, scores, certs, champions, applications] = await Promise.all([
      cycleAttendance(ids), cycleAssessments(ids), cycleCertifications(id), listChampions(), cycleApplications(id),
    ]);
    return { cycle, participants, attendance, scores, certs, champions, applications };
  }, [id]);

  const [busy, setBusy] = React.useState(false);
  const [enrolId, setEnrolId] = React.useState('');
  const [override, setOverride] = React.useState<{ cert: Certification; status: string; reason: string } | null>(null);

  // Attendance and scores can be recorded with no connection (offline/queue.ts):
  // what was entered here is shown until the page reloads from the server.
  const { save } = useSync();
  const [localPresent, setLocalPresent] = React.useState<Map<string, boolean>>(new Map());
  const [localScores, setLocalScores] = React.useState<Map<string, number>>(new Map());
  const record = async (kind: 'attendance' | 'score', key: string, payload: Record<string, unknown>, undo: () => void) => {
    try {
      const outcome = await save(kind, payload);
      if (outcome === 'queued') toast.success(t('offline.savedOnPhone'));
      else {
        if (kind === 'attendance') setLocalPresent((m) => { const n = new Map(m); n.delete(key); return n; });
        else setLocalScores((m) => { const n = new Map(m); n.delete(key); return n; });
        state.reload();
      }
    } catch (err) {
      undo();
      reportError(err, { context: 'sawasawa:cycle' });
      toast.error(errorText(err, t('common.saveFailed')));
    }
  };

  const run = async (fn: () => Promise<unknown>, ok?: string) => {
    setBusy(true);
    try {
      await fn();
      if (ok) toast.success(ok);
      state.reload();
    } catch (err) {
      reportError(err, { context: 'sawasawa:cycle' });
      toast.error(errorText(err, t('common.saveFailed')));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Loadable state={state}>
      {(d) => {
        if (!d) return <p className="text-stone-500">{t('training.notFound')}</p>;
        const { cycle } = d;
        const canManage = access.isCoordinator || (access.isProgrammeOfficer && cycle.type === 'advanced_leadership');
        const days = cycleDays(cycle.start_date, cycle.end_date);
        const champions = new Map(d.champions.map((c) => [c.id, c]));
        const serverPresent = new Set(d.attendance.filter((a) => a.present).map((a) => `${a.participant_id}|${a.day}`));
        const serverRecorded = new Set(d.attendance.map((a) => `${a.participant_id}|${a.day}`));
        const present = new Set([...serverPresent, ...[...localPresent].filter(([, v]) => v).map(([k]) => k)]);
        for (const [k, v] of localPresent) if (!v) present.delete(k);
        const serverScores = new Map(d.scores.map((s) => [s.participant_id, Number(s.score)]));
        const scores = new Map([...serverScores, ...localScores]);
        const certs = new Map(d.certs.map((c) => [c.participant_id, c]));
        const enrolled = new Set(d.participants.map((p) => p.champion_id));

        return (
          <>
            <PageHeader
              title={cycle.title}
              description={`${t(`cycleType.${cycle.type}`)} · ${formatDate(cycle.start_date, i18n.language)} – ${formatDate(cycle.end_date, i18n.language)} · ${t('training.passMark')}: ${cycle.pass_mark}`}
              actions={<Link to="/sawasawa/training"><Button variant="ghost">{t('common.back')}</Button></Link>}
            />
            {canManage && (
              <Section title={t('training.status')}>
                <Select label={t('training.status')} value={cycle.status} onChange={(e) => run(() => saveCycle({ id: cycle.id, status: e.target.value }), t('common.saved'))}>
                  {CYCLE_STATUSES.map((s) => <option key={s} value={s}>{t(`cycleStatus.${s}`)}</option>)}
                </Select>
              </Section>
            )}

            {d.applications.length > 0 && (
              <Section title={t('training.applications')}>
                <Table
                  empty=""
                  head={[t('training.champion'), t('common.organisation'), t('training.status'), '']}
                  rows={d.applications.map((a) => {
                    const ch = champions.get(a.champion_id);
                    return [
                      ch?.full_name ?? '—', orgName(ch?.organisation_id), t(`application.${a.status}`),
                      canManage ? (
                        <div key="b" className="flex gap-1">
                          <Button size="sm" variant="secondary" disabled={busy} onClick={() => run(async () => {
                            await setApplicationStatus(a.id, 'shortlisted');
                            if (!enrolled.has(a.champion_id)) await enrol(cycle.id, a.champion_id);
                          })}>{t('training.shortlist')}</Button>
                          <Button size="sm" variant="ghost" disabled={busy} onClick={() => run(() => setApplicationStatus(a.id, 'not_shortlisted'))}>{t('training.decline')}</Button>
                        </div>
                      ) : null,
                    ];
                  })}
                />
              </Section>
            )}

            <Section title={t('training.participants')}
              actions={canManage && (
                <div className="flex gap-2 items-end">
                  <Select label={t('training.enrol')} value={enrolId} onChange={(e) => setEnrolId(e.target.value)}>
                    <option value="" />
                    {d.champions.filter((c) => !enrolled.has(c.id)).map((c) => <option key={c.id} value={c.id}>{c.full_name}</option>)}
                  </Select>
                  <Button size="sm" disabled={!enrolId || busy} onClick={() => run(() => enrol(cycle.id, enrolId).then(() => setEnrolId('')))}>{t('training.add')}</Button>
                </div>
              )}>
              <Table
                empty={t('training.noParticipants')}
                head={[t('training.champion'), ...days.map((day) => day.slice(5)), t('training.score'), t('training.rule'), t('training.certification'), '']}
                rows={d.participants.map((p) => {
                  const ch = champions.get(p.champion_id);
                  const attended = days.filter((day) => present.has(`${p.id}|${day}`)).length;
                  const score = scores.get(p.id) ?? null;
                  const cert = certs.get(p.id);
                  return [
                    ch?.full_name ?? '—',
                    ...days.map((day) => (
                      <input key={day} type="checkbox" aria-label={`${ch?.full_name} ${day}`} disabled={!canManage || busy}
                        checked={present.has(`${p.id}|${day}`)} onChange={(e) => {
                          const key = `${p.id}|${day}`;
                          const value = e.target.checked;
                          const before = localPresent.get(key);
                          setLocalPresent((m) => new Map(m).set(key, value));
                          void record('attendance', key, {
                            participantId: p.id, day, present: value,
                            seen: serverRecorded.has(key) ? serverPresent.has(key) : null,
                            organisationId: ch?.organisation_id ?? null,
                          }, () => setLocalPresent((m) => { const n = new Map(m); if (before === undefined) n.delete(key); else n.set(key, before); return n; }));
                        }} />
                    )),
                    canManage ? (
                      <input key="s" type="number" min={0} max={100} className="w-16 rounded border border-stone-300 px-2 py-1" defaultValue={score ?? ''}
                        aria-label={t('training.score')}
                        onBlur={(e) => {
                          if (e.target.value === '' || Number(e.target.value) === score) return;
                          const value = Number(e.target.value);
                          const before = localScores.get(p.id);
                          setLocalScores((m) => new Map(m).set(p.id, value));
                          void record('score', p.id, {
                            participantId: p.id, score: value, seen: serverScores.get(p.id) ?? null,
                            organisationId: ch?.organisation_id ?? null,
                          }, () => setLocalScores((m) => { const n = new Map(m); if (before === undefined) n.delete(p.id); else n.set(p.id, before); return n; }));
                        }} />
                    ) : (score ?? '—'),
                    meetsCertificationRule(attended, days.length, score, Number(cycle.pass_mark)) ? '✓' : '—',
                    cert ? (
                      <span key="c" className="flex items-center gap-1">
                        <Badge tone={cert.status === 'certified' ? 'success' : 'neutral'}>{t(`certStatus.${cert.status}`)}</Badge>
                        {cert.overridden && <Badge tone="warning" title={cert.override_reason ?? ''}>{t('training.overridden')}</Badge>}
                      </span>
                    ) : '—',
                    <div key="a" className="flex gap-1">
                      {cert?.status === 'certified' && ch && (
                        <Button size="sm" variant="ghost" aria-label={t('training.certificate')} onClick={() => downloadCertificate({
                          fullName: ch.full_name, cycleTitle: cycle.title, startDate: cycle.start_date, endDate: cycle.end_date,
                          certifiedAt: cert.certified_at ?? '', verificationCode: cert.verification_code, organisationId: ch.organisation_id,
                        }, {
                          heading: t('certificate.heading'), certifies: t('certificate.certifies'), completed: t('certificate.completed'),
                          dates: t('training.dates'), verify: t('certificate.verify'), code: t('certificate.code'),
                        }).catch((err) => toast.error(errorText(err, t('common.saveFailed'))))}>
                          <Download className="h-4 w-4" />
                        </Button>
                      )}
                      {access.isCoordinator && cert && (
                        <Button size="sm" variant="ghost" onClick={() => setOverride({ cert, status: cert.status === 'certified' ? 'not_certified' : 'certified', reason: '' })}>
                          {t('training.override')}
                        </Button>
                      )}
                    </div>,
                  ];
                })}
              />
              {canManage && d.participants.length > 0 && (
                <div className="mt-4 flex flex-wrap gap-2">
                  <Button loading={busy} onClick={() => run(() => evaluateCertification(cycle.id), t('training.evaluated'))}>{t('training.evaluate')}</Button>
                  <Button variant="secondary" onClick={() => run(async () => {
                    await logExport('ssc_training_cycle', null, { cycle_id: cycle.id, format: 'csv' });
                    const header = [t('training.champion'), t('common.organisation'), ...days, t('training.score'), t('training.certification')];
                    const lines = d.participants.map((p) => {
                      const ch = champions.get(p.champion_id);
                      return [ch?.full_name ?? '', orgName(ch?.organisation_id), ...days.map((day) => (present.has(`${p.id}|${day}`) ? '1' : '0')),
                        String(scores.get(p.id) ?? ''), certs.get(p.id)?.status ?? ''];
                    });
                    const { sanitizeCsvCell } = await import('../../../lib/csv');
                    const csv = [header, ...lines].map((r) => r.map((x) => `"${sanitizeCsvCell(x).replace(/"/g, '""')}"`).join(',')).join('\n');
                    const a = document.createElement('a');
                    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
                    a.download = `${cycle.title.replace(/[^\w-]+/g, '_')}_attendance.csv`;
                    a.click();
                  })}>{t('training.exportAttendance')}</Button>
                </div>
              )}
            </Section>

            <Modal isOpen={override !== null} onClose={() => setOverride(null)} title={t('training.override')}
              footer={override && (
                <Button loading={busy} disabled={override.reason.trim().length < 5}
                  onClick={() => run(() => overrideCertification(override.cert.id, override.status, override.reason.trim()).then(() => setOverride(null)), t('training.overrideSaved'))}>
                  {t('common.save')}
                </Button>
              )}>
              {override && (
                <div className="space-y-3">
                  <p className="text-sm text-stone-600">{t('training.overrideHelp')}</p>
                  <Select label={t('training.certification')} value={override.status} onChange={(e) => setOverride({ ...override, status: e.target.value })}>
                    <option value="certified">{t('certStatus.certified')}</option>
                    <option value="not_certified">{t('certStatus.not_certified')}</option>
                  </Select>
                  <Textarea label={t('training.overrideReason')} required value={override.reason} onChange={(e) => setOverride({ ...override, reason: e.target.value })} />
                </div>
              )}
            </Modal>
          </>
        );
      }}
    </Loadable>
  );
}
