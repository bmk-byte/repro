import { useTranslation } from 'react-i18next';
import { Badge, Card, Select } from '../../components/ui';
import { toast } from '../../lib/toast';
import { useSsc } from '../SscContext';
import { listWorkplan, updateWorkplan } from '../data/api';
import { WORKPLAN_STATUSES } from '../data/types';
import { Loadable, PageHeader, Table, errorText, formatDate, today, useLoad } from '../ui';

const TONE: Record<string, 'neutral' | 'info' | 'success' | 'warning' | 'danger'> = {
  not_started: 'neutral', in_progress: 'info', done: 'success', delayed: 'warning', cancelled: 'danger',
};

/** Workplan tracker, August 2026 – July 2027 (brief §2.6). */
export default function WorkplanPage() {
  const { t, i18n } = useTranslation('sawasawa');
  const { access } = useSsc();
  const state = useLoad(listWorkplan, []);
  const canEdit = access.isCoordinator || access.isProgrammeOfficer;

  return (
    <>
      <PageHeader title={t('workplan.title')} description={t('workplan.intro')} />
      <Loadable state={state}>
        {(rows) => (
          <Card>
            <Table empty={t('workplan.empty')}
              head={[t('workplan.code'), t('workplan.activity'), t('workplan.phase'), t('workplan.owner'), t('workplan.due'), t('workplan.status')]}
              rows={rows.map((a) => {
                const overdue = a.due_date < today() && !['done', 'cancelled'].includes(a.status);
                return [
                  a.code, a.title, t(`workplan.phases.${a.phase}`), a.owner ?? '—',
                  <span key="d" className={overdue ? 'text-danger font-medium' : ''}>{formatDate(a.due_date, i18n.language)}</span>,
                  canEdit ? (
                    <Select key="s" label={t('workplan.status')} value={a.status}
                      onChange={(e) => updateWorkplan(a.id, { status: e.target.value }).then(state.reload).catch((err) => toast.error(errorText(err, t('common.saveFailed'))))}>
                      {WORKPLAN_STATUSES.map((s) => <option key={s} value={s}>{t(`workplan.statuses.${s}`)}</option>)}
                    </Select>
                  ) : <Badge key="s" tone={TONE[a.status]}>{t(`workplan.statuses.${a.status}`)}</Badge>,
                ];
              })} />
          </Card>
        )}
      </Loadable>
    </>
  );
}
