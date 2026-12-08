import { useTranslation } from 'react-i18next';
import { Badge, Button } from '../../components/ui';
import { toast } from '../../lib/toast';
import { reportError } from '../../lib/errorReporting';
import { useSsc } from '../SscContext';
import { openSyncConflicts, resolveSyncConflict } from '../data/api';
import { Loadable, PageHeader, Section, Table, errorText, formatDateTime, useLoad } from '../ui';

/**
 * Entries sent from a phone after being saved offline that either replaced
 * a value someone else had changed in the meantime, or look like a second
 * record of the same event. The queued value was kept (last writer wins);
 * this list is for checking it. Supervisors see their organisation,
 * coordinators all.
 */
export default function SyncConflictsPage() {
  const { t, i18n } = useTranslation('sawasawa');
  const { orgName } = useSsc();
  const state = useLoad(openSyncConflicts, []);

  const resolve = async (id: string) => {
    try {
      await resolveSyncConflict(id);
      toast.success(t('conflicts.resolved'));
      state.reload();
    } catch (err) {
      reportError(err, { context: 'sawasawa:resolveConflict' });
      toast.error(errorText(err, t('common.saveFailed')));
    }
  };

  return (
    <>
      <PageHeader title={t('conflicts.title')} description={t('conflicts.intro')} />
      <Loadable state={state}>
        {(rows) => (
          <Section title={t('conflicts.open', { count: rows.length })}>
            <Table
              empty={t('conflicts.none')}
              head={[t('conflicts.kind'), t('conflicts.record'), t('common.organisation'), t('conflicts.savedOnPhone'), t('conflicts.sent'), '']}
              rows={rows.map((c) => [
                <Badge key="k" tone={c.kind === 'overwritten' ? 'warning' : 'neutral'}>{t(`conflicts.kinds.${c.kind}`)}</Badge>,
                t(`conflicts.entities.${c.entity_type}`, { defaultValue: c.entity_type }),
                orgName(c.organisation_id),
                formatDateTime(c.device_recorded_at, i18n.language),
                formatDateTime(c.created_at, i18n.language),
                <Button key="r" size="sm" variant="secondary" onClick={() => void resolve(c.id)}>{t('conflicts.markChecked')}</Button>,
              ])}
            />
          </Section>
        )}
      </Loadable>
    </>
  );
}
