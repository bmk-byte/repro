import React from 'react';
import { useTranslation } from 'react-i18next';
import { FileDown } from 'lucide-react';
import { Button, Card, Input, Select } from '../../components/ui';
import { toast } from '../../lib/toast';
import { reportError } from '../../lib/errorReporting';
import { useSsc } from '../SscContext';
import { monthRange, programmeYearRange, quarterRange } from '../data/logic';
import { exportPack, packCodes, type PackKind } from '../exports';
import { PageHeader, errorText } from '../ui';

/** Monthly report, quarterly pack and annual report, in PDF and Excel (brief §2.8). */
export default function ExportsPage() {
  const { t } = useTranslation('sawasawa');
  const { access, organisations } = useSsc();
  const [kind, setKind] = React.useState<PackKind>('monthly');
  const [anchor, setAnchor] = React.useState(new Date().toISOString().slice(0, 10));
  const [org, setOrg] = React.useState(access.supervisedOrgs.length === 1 && !access.isCoordinator && !access.isMeOfficer ? access.supervisedOrgs[0] : '');
  const [busy, setBusy] = React.useState<'pdf' | 'xlsx' | null>(null);

  const d = new Date(`${anchor}T12:00:00`);
  const range = kind === 'monthly' ? monthRange(d) : kind === 'quarterly' ? quarterRange(d) : programmeYearRange(d);
  const orgChoices = access.isCoordinator || access.isMeOfficer ? organisations : organisations.filter((o) => access.supervisedOrgs.includes(o.id));

  async function run(format: 'pdf' | 'xlsx') {
    setBusy(format);
    try {
      await exportPack(kind, { ...range, organisationId: org || undefined }, format, {
        title: t(`exports.kinds.${kind}`), period: t('dashboard.period'), generated: t('exports.generated'),
        indicator: t('exports.indicator'), value: t('exports.value'), target: t('exports.target'), baseline: t('exports.baseline'),
        hidden: t('exports.hidden'), category: t('exports.category'), suppressedNote: t('dashboard.suppressedNote'),
      });
    } catch (err) {
      reportError(err, { context: 'sawasawa:exportPack' });
      toast.error(errorText(err, t('exports.failed')));
    } finally {
      setBusy(null);
    }
  }

  return (
    <>
      <PageHeader title={t('exports.title')} description={t('exports.intro')} />
      <Card className="max-w-2xl space-y-4">
        <Select label={t('exports.kind')} value={kind} onChange={(e) => setKind(e.target.value as PackKind)}>
          {(['monthly', 'quarterly', 'annual'] as const).map((k) => <option key={k} value={k}>{t(`exports.kinds.${k}`)}</option>)}
        </Select>
        <Input type="date" label={t('exports.anyDate')} value={anchor} onChange={(e) => setAnchor(e.target.value)}
          helperText={t('exports.range', { from: range.from, to: range.to, n: packCodes(kind).length })} />
        {orgChoices.length > 0 && (
          <Select label={t('common.organisation')} value={org} onChange={(e) => setOrg(e.target.value)}>
            {(access.isCoordinator || access.isMeOfficer) && <option value="">{t('common.all')}</option>}
            {orgChoices.map((o) => <option key={o.id} value={o.id}>{o.short_name || o.name}</option>)}
          </Select>
        )}
        <div className="flex gap-2">
          <Button loading={busy === 'pdf'} disabled={busy !== null} onClick={() => run('pdf')}><FileDown className="h-4 w-4" />PDF</Button>
          <Button variant="secondary" loading={busy === 'xlsx'} disabled={busy !== null} onClick={() => run('xlsx')}><FileDown className="h-4 w-4" />Excel</Button>
        </div>
        <p className="text-xs text-stone-500">{t('exports.audited')}</p>
      </Card>
    </>
  );
}
