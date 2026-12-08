import React from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Plus } from 'lucide-react';
import { Button, Select } from '../../../components/ui';
import { useSsc } from '../../SscContext';
import { getSetting, listCaseTypes, listCases, listChampions } from '../../data/api';
import { DEFAULT_STOP_TYPES } from '../../data/logic';
import { CASE_STATUSES } from '../../data/types';
import { Loadable, PageHeader, Table, formatDateTime, useLoad } from '../../ui';
import { ClockBadge } from '../HomePage';

/**
 * Case list. Shows the pseudonym only: names are never listed, and only the
 * handling SSC and their supervisor can open them, one case at a time.
 */
export default function CasesPage() {
  const { t, i18n } = useTranslation('sawasawa');
  const { access, orgName, districtName } = useSsc();
  const [status, setStatus] = React.useState('open');
  const [org, setOrg] = React.useState('');

  const state = useLoad(async () => {
    const [cases, types, champions, stopTypes] = await Promise.all([
      listCases(), listCaseTypes(), listChampions(), getSetting<string[]>('rr_stop_types', DEFAULT_STOP_TYPES),
    ]);
    return { cases, types: new Map(types.map((x) => [x.id, x.label])), champions: new Map(champions.map((c) => [c.id, c.full_name])), stopTypes };
  }, []);

  return (
    <>
      <PageHeader
        title={t('cases.title')}
        description={access.isCoordinator && access.fieldOrgs.length === 0 ? t('cases.coordinatorNote') : undefined}
        actions={access.canRecordField && <Link to="/sawasawa/cases/new"><Button><Plus className="h-4 w-4" />{t('home.addCase')}</Button></Link>}
      />
      <Loadable state={state}>
        {(d) => {
          const orgs = [...new Set(d.cases.map((c) => c.organisation_id))];
          const rows = d.cases
            .filter((c) => status === 'all' || (status === 'open' ? !['closed', 'filed'].includes(c.status) : c.status === status))
            .filter((c) => !org || c.organisation_id === org);
          return (
            <>
              <div className="grid gap-3 sm:grid-cols-3 mb-4">
                <Select label={t('cases.filterStatus')} value={status} onChange={(e) => setStatus(e.target.value)}>
                  <option value="open">{t('cases.open')}</option>
                  <option value="all">{t('common.all')}</option>
                  {CASE_STATUSES.map((s) => <option key={s} value={s}>{t(`status.${s}`)}</option>)}
                </Select>
                {orgs.length > 1 && (
                  <Select label={t('common.organisation')} value={org} onChange={(e) => setOrg(e.target.value)}>
                    <option value="">{t('common.all')}</option>
                    {orgs.map((o) => <option key={o} value={o}>{orgName(o)}</option>)}
                  </Select>
                )}
              </div>
              <Table
                empty={t('cases.empty')}
                head={[t('cases.number'), t('cases.survivor'), t('cases.type'), t('common.organisation'), t('common.district'), t('cases.identifiedAt'), t('cases.handler'), t('cases.status'), t('cases.clock')]}
                rows={rows.map((c) => [
                  <Link key="n" className="text-primary font-medium" to={`/sawasawa/cases/${c.id}`}>{c.case_number}</Link>,
                  <span key="p" className="font-mono text-xs">{c.survivor_pseudonym_id}</span>,
                  d.types.get(c.case_type_id) ?? '—',
                  orgName(c.organisation_id),
                  districtName(c.district_id),
                  formatDateTime(c.identified_at, i18n.language),
                  d.champions.get(c.handling_champion_id) ?? '—',
                  t(`status.${c.status}`),
                  <ClockBadge key="c" c={c} stopTypes={d.stopTypes} />,
                ])}
              />
            </>
          );
        }}
      </Loadable>
    </>
  );
}
