import React from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Card } from '../../components/ui';
import { toast } from '../../lib/toast';
import { useSsc } from '../SscContext';
import { pendingRegistrations, reviewRegistration } from '../data/api';
import { Loadable, PageHeader, Table, errorText, formatDate, useLoad } from '../ui';

/** Partner supervisors approve people asking to join as SSCs (brief §2.1). */
export default function RegistrationsPage() {
  const { t, i18n } = useTranslation('sawasawa');
  const { orgName, districtName } = useSsc();
  const state = useLoad(pendingRegistrations, []);
  const [busy, setBusy] = React.useState<string | null>(null);

  async function decide(id: string, approve: boolean) {
    const note = approve ? '' : window.prompt(t('registrations.rejectReason')) ?? null;
    if (note === null) return;
    setBusy(id);
    try {
      await reviewRegistration(id, approve, note || undefined);
      toast.success(approve ? t('registrations.approved') : t('registrations.rejected'));
      state.reload();
    } catch (err) {
      toast.error(errorText(err, t('common.saveFailed')));
    } finally {
      setBusy(null);
    }
  }

  return (
    <>
      <PageHeader title={t('registrations.title')} description={t('registrations.intro')} />
      <Loadable state={state}>
        {(rows) => (
          <Card>
            <Table empty={t('registrations.empty')}
              head={[t('common.name'), t('common.organisation'), t('common.district'), t('providers.phone'), t('common.date'), '']}
              rows={rows.map((r) => [
                r.full_name, orgName(r.organisation_id), districtName(r.district_id), r.phone ?? '—', formatDate(r.created_at, i18n.language),
                <div key="b" className="flex gap-1">
                  <Button size="sm" loading={busy === r.id} onClick={() => decide(r.id, true)}>{t('registrations.approve')}</Button>
                  <Button size="sm" variant="ghost" disabled={busy === r.id} onClick={() => decide(r.id, false)}>{t('registrations.reject')}</Button>
                </div>,
              ])} />
          </Card>
        )}
      </Loadable>
    </>
  );
}
