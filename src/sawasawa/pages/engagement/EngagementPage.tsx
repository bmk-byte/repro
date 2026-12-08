import React from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Paperclip, Plus } from 'lucide-react';
import { Badge, Button, Modal, Tabs } from '../../../components/ui';
import FileAttachments from '../../../core/files/FileAttachments';
import { useSsc } from '../../SscContext';
import { listMeetings, listSessions, listSurveys } from '../../data/api';
import type { Meeting } from '../../data/types';
import { Loadable, PageHeader, Table, formatDate, useLoad } from '../../ui';

export default function EngagementPage() {
  const { t, i18n } = useTranslation('sawasawa');
  const { access, orgName, districtName } = useSsc();
  const [tab, setTab] = React.useState('sessions');
  const [minutesFor, setMinutesFor] = React.useState<Meeting | null>(null);

  const state = useLoad(async () => {
    const [sessions, meetings, surveys] = await Promise.all([listSessions(), listMeetings(), listSurveys()]);
    return { sessions, meetings, surveys };
  }, []);

  const addLink = { sessions: '/sawasawa/engagement/sessions/new', meetings: '/sawasawa/engagement/meetings/new', surveys: '/sawasawa/engagement/surveys/new' }[tab];

  return (
    <>
      <PageHeader
        title={t('engagement.title')}
        actions={access.canRecordField && addLink && <Link to={addLink}><Button><Plus className="h-4 w-4" />{t(`engagement.add.${tab}`)}</Button></Link>}
      />
      <Tabs
        className="mb-4"
        activeId={tab}
        onChange={setTab}
        tabs={[
          { id: 'sessions', label: t('engagement.sessions') },
          { id: 'meetings', label: t('engagement.meetings') },
          { id: 'surveys', label: t('engagement.surveys') },
        ]}
      />
      <Loadable state={state}>
        {(d) => (
          <>
            {tab === 'sessions' && (
              <Table
                empty={t('engagement.noSessions')}
                head={[t('common.date'), t('common.organisation'), t('common.district'), t('engagement.attendance'), t('engagement.independent')]}
                rows={d.sessions.map((s) => [
                  formatDate(s.session_date, i18n.language), orgName(s.organisation_id), districtName(s.district_id),
                  t(`engagement.mode.${s.attendance_mode}`),
                  s.independent_activity ? <Badge key="i" tone="success">{t('common.yes')}</Badge> : t('common.no'),
                ])}
              />
            )}
            {tab === 'meetings' && (
              <Table
                empty={t('engagement.noMeetings')}
                head={[t('common.date'), t('engagement.meetingTitle'), t('engagement.actors'), t('engagement.actionPoints'), '']}
                rows={d.meetings.map((m) => [
                  formatDate(m.meeting_date, i18n.language),
                  m.title ?? '—',
                  m.actor_types.map((a) => t(`actor.${a}`)).join(', ') || '—',
                  m.action_points ? <span key="a" className="line-clamp-2">{m.action_points}</span> : '—',
                  <Button key="f" size="sm" variant="ghost" onClick={() => setMinutesFor(m)}><Paperclip className="h-4 w-4" />{t('engagement.minutes')}</Button>,
                ])}
              />
            )}
            {tab === 'surveys' && (
              <>
                <p className="text-sm text-stone-600 mb-3">
                  {t('engagement.surveySummary', {
                    n: d.surveys.length,
                    passed: d.surveys.filter((s) => s.passed).length,
                  })}
                </p>
                <Table
                  empty={t('engagement.noSurveys')}
                  head={[t('common.date'), t('common.district'), t('engagement.respondent'), t('engagement.result')]}
                  rows={d.surveys.map((s) => [
                    formatDate(s.survey_date, i18n.language), districtName(s.district_id),
                    `${t(`sex.${s.respondent_sex}`)} · ${t(`age.${s.respondent_age_band}`)}`,
                    s.passed ? <Badge key="p" tone="success">{t('engagement.aware')}</Badge> : <Badge key="p">{t('engagement.notAware')}</Badge>,
                  ])}
                />
              </>
            )}
          </>
        )}
      </Loadable>
      <Modal isOpen={minutesFor !== null} onClose={() => setMinutesFor(null)} title={t('engagement.minutes')}>
        {minutesFor && (
          <>
            <p className="text-sm text-stone-600 mb-3">{t('engagement.minutesHelp')}</p>
            <FileAttachments module="sawasawa" organisationId={minutesFor.organisation_id} entityType="meeting" entityId={minutesFor.id}
              readOnly={!access.fieldOrgs.includes(minutesFor.organisation_id)} />
          </>
        )}
      </Modal>
    </>
  );
}
