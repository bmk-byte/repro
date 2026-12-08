import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { AlertTriangle, ClipboardList, Clock, MessageSquare, Plus, Users } from 'lucide-react';
import { Badge, Button, Card, KpiCard } from '../../components/ui';
import { useSsc } from '../SscContext';
import { getSetting, listCases, listMeetings, listSessions } from '../data/api';
import { DEFAULT_STOP_TYPES, monthRange, rapidResponseClock } from '../data/logic';
import { Loadable, PageHeader, useLoad } from '../ui';
import type { SscCase } from '../data/types';

/** Time left on the 48-hour clock, as a badge. */
export function ClockBadge({ c, stopTypes }: { c: SscCase; stopTypes: string[] }) {
  const { t } = useTranslation('sawasawa');
  const clock = rapidResponseClock(c, new Date(), stopTypes);
  if (clock.stage === 'done') return <Badge tone="success">{t('clock.responded')}</Badge>;
  if (clock.breached) return <Badge tone="danger" icon={<AlertTriangle className="h-3 w-3" />}>{t('clock.breached')}</Badge>;
  const tone = clock.stage === '36h' ? 'danger' : clock.stage === '24h' ? 'warning' : 'info';
  return <Badge tone={tone} icon={<Clock className="h-3 w-3" />}>{t('clock.left', { hours: Math.max(0, Math.floor(clock.hoursLeft ?? 0)) })}</Badge>;
}

/** Home: for SSCs and supervisors, open cases and this month's counts (brief §2.8). */
export default function HomePage() {
  const { t } = useTranslation('sawasawa');
  const { access, champion } = useSsc();
  const month = monthRange(new Date());

  const state = useLoad(async () => {
    if (!access.canRecordField && !access.isCoordinator) return null;
    const [cases, sessions, meetings, stopTypes] = await Promise.all([
      listCases(),
      access.canRecordField ? listSessions() : Promise.resolve([]),
      access.canRecordField ? listMeetings() : Promise.resolve([]),
      getSetting<string[]>('rr_stop_types', DEFAULT_STOP_TYPES),
    ]);
    return { cases, sessions, meetings, stopTypes };
  }, [access.canRecordField, access.isCoordinator]);

  if (!access.canRecordField && !access.isCoordinator) {
    return (
      <>
        <PageHeader title={t('home.title')} description={t('home.aggregateIntro')} />
        <div className="grid gap-3 sm:grid-cols-2">
          <Card><Link className="text-primary font-medium" to="/sawasawa/dashboard">{t('nav.dashboard')} →</Link><p className="text-sm text-stone-500 mt-1">{t('home.dashboardHint')}</p></Card>
          {access.isProgrammeOfficer && <Card><Link className="text-primary font-medium" to="/sawasawa/sustainability">{t('nav.sustainability')} →</Link></Card>}
          {access.isProgrammeOfficer && <Card><Link className="text-primary font-medium" to="/sawasawa/training">{t('nav.training')} →</Link></Card>}
        </div>
      </>
    );
  }

  return (
    <>
      <PageHeader
        title={champion ? t('home.greeting', { name: champion.full_name.split(' ')[0] }) : t('home.title')}
        description={access.sscOrgs.length > 0 && !champion ? t('home.noChampionRecord') : undefined}
      />
      {access.canRecordField && (
        <div className="grid grid-cols-3 gap-2 mb-5">
          <Link to="/sawasawa/cases/new"><Button className="w-full" size="lg"><Plus className="h-4 w-4" />{t('home.addCase')}</Button></Link>
          <Link to="/sawasawa/engagement/sessions/new"><Button className="w-full" size="lg" variant="secondary"><Users className="h-4 w-4" />{t('home.addSession')}</Button></Link>
          <Link to="/sawasawa/engagement/meetings/new"><Button className="w-full" size="lg" variant="secondary"><MessageSquare className="h-4 w-4" />{t('home.addMeeting')}</Button></Link>
        </div>
      )}
      <Loadable state={state}>
        {(d) => {
          if (!d) return null;
          const inMonth = (date: string) => date >= month.from && date <= month.to + 'T99';
          const open = d.cases.filter((c) => c.status !== 'closed' && c.status !== 'filed');
          const waiting = open
            .filter((c) => !rapidResponseClock(c, new Date(), d.stopTypes).stopped)
            .sort((a, b) => a.identified_at.localeCompare(b.identified_at));
          return (
            <>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-5">
                <KpiCard label={t('home.openCases')} value={open.length} icon={<ClipboardList className="h-5 w-5" />} />
                <KpiCard label={t('home.casesThisMonth')} value={d.cases.filter((c) => inMonth(c.identified_at)).length} />
                <KpiCard label={t('home.sessionsThisMonth')} value={d.sessions.filter((s) => inMonth(s.session_date)).length} />
                <KpiCard label={t('home.meetingsThisMonth')} value={d.meetings.filter((m) => inMonth(m.meeting_date)).length} />
              </div>
              <Card>
                <h3 className="font-semibold text-stone-800 mb-3">{t('home.awaitingResponse')}</h3>
                {waiting.length === 0 ? (
                  <p className="text-sm text-stone-500">{t('home.noneWaiting')}</p>
                ) : (
                  <ul className="divide-y divide-stone-100">
                    {waiting.map((c) => (
                      <li key={c.id}>
                        <Link to={`/sawasawa/cases/${c.id}`} className="flex items-center justify-between gap-3 py-3">
                          <span>
                            <span className="font-medium text-stone-900">{c.case_number}</span>
                            <span className="block text-xs text-stone-500">{c.survivor_pseudonym_id} · {t(`status.${c.status}`)}</span>
                          </span>
                          <ClockBadge c={c} stopTypes={d.stopTypes} />
                        </Link>
                      </li>
                    ))}
                  </ul>
                )}
              </Card>
            </>
          );
        }}
      </Loadable>
    </>
  );
}
