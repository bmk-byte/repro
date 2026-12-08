import React from 'react';
import { useTranslation } from 'react-i18next';
import { Upload } from 'lucide-react';
import Papa from 'papaparse';
import { Badge, Button, Card, Modal } from '../../components/ui';
import { toast } from '../../lib/toast';
import { reportError } from '../../lib/errorReporting';
import { useSsc } from '../SscContext';
import { championImportAllowed, createCohort, insertChampions, listChampions, listCohorts } from '../data/api';
import { validateChampionRows, type ChampionImportRow, type ImportIssue } from '../data/logic';
import { Loadable, PageHeader, Table, errorText, formatDate, useLoad } from '../ui';

const TEMPLATE = 'full_name,email,phone,sex,organisation,district,cohort\n';

/** Champion registry, with the CSV import for the pilot champions (brief §2.2). */
export default function ChampionsPage() {
  const { t, i18n } = useTranslation('sawasawa');
  const { userId, access, organisations, districts, orgName, districtName } = useSsc();
  const state = useLoad(async () => {
    const [champions, cohorts] = await Promise.all([listChampions(), listCohorts()]);
    return { champions, cohorts };
  }, []);
  const [preview, setPreview] = React.useState<{ rows: ChampionImportRow[]; issues: ImportIssue[] } | null>(null);
  const [importing, setImporting] = React.useState(false);
  const canImport = access.isCoordinator || access.supervisedOrgs.length > 0;

  const norm = (s: string) => s.trim().toLowerCase();
  const findOrg = (name: string) => organisations.find((o) => norm(o.name) === norm(name) || (o.short_name && norm(o.short_name) === norm(name)));
  const findDistrict = (name: string | null) => (name ? districts.find((x) => norm(x.name) === norm(name)) : undefined);

  function onFile(file: File) {
    Papa.parse<Record<string, string>>(file, {
      header: true,
      skipEmptyLines: true,
      transformHeader: (h) => h.trim().toLowerCase(),
      complete: (res) => {
        const { valid, issues } = validateChampionRows(res.data.slice(0, 500));
        const rows: ChampionImportRow[] = [];
        valid.forEach((r, i) => {
          const org = findOrg(r.organisation);
          if (!org) issues.push({ row: i + 2, message: 'unknown_organisation' });
          else if (!access.isCoordinator && !access.supervisedOrgs.includes(org.id)) issues.push({ row: i + 2, message: 'not_your_organisation' });
          else if (r.district && !findDistrict(r.district)) issues.push({ row: i + 2, message: 'unknown_district' });
          else rows.push(r);
        });
        setPreview({ rows, issues });
      },
      error: () => toast.error(t('champions.readFailed')),
    });
  }

  async function runImport(existingCohorts: { id: string; name: string }[]) {
    if (!preview) return;
    setImporting(true);
    try {
      if (!(await championImportAllowed(userId))) {
        toast.error(t('champions.tooManyImports'));
        return;
      }
      const cohortIds = new Map(existingCohorts.map((c) => [norm(c.name), c.id]));
      for (const name of new Set(preview.rows.map((r) => r.cohort).filter(Boolean) as string[])) {
        if (!cohortIds.has(norm(name)) && access.isCoordinator) cohortIds.set(norm(name), (await createCohort(name)).id);
      }
      await insertChampions(preview.rows.map((r) => ({
        full_name: r.full_name, email: r.email, phone: r.phone, sex: r.sex as never,
        organisation_id: findOrg(r.organisation)!.id,
        district_id: findDistrict(r.district)?.id ?? null,
        cohort_id: r.cohort ? cohortIds.get(norm(r.cohort)) ?? null : null,
      })));
      toast.success(t('champions.imported', { n: preview.rows.length }));
      setPreview(null);
      state.reload();
    } catch (err) {
      reportError(err, { context: 'sawasawa:importChampions' });
      toast.error(errorText(err, t('champions.importFailed')));
    } finally {
      setImporting(false);
    }
  }

  return (
    <>
      <PageHeader
        title={t('champions.title')}
        description={t('champions.intro')}
        actions={canImport && (
          <>
            <a className="text-sm text-primary self-center" download="champions_template.csv" href={`data:text/csv;charset=utf-8,${encodeURIComponent(TEMPLATE)}`}>{t('champions.template')}</a>
            <label className="inline-flex">
              <input type="file" accept=".csv,text/csv" className="sr-only" onChange={(e) => e.target.files?.[0] && onFile(e.target.files[0])} />
              <span className="inline-flex items-center gap-2 rounded-lg bg-primary px-4 py-2 text-sm font-medium text-white cursor-pointer"><Upload className="h-4 w-4" />{t('champions.import')}</span>
            </label>
          </>
        )}
      />
      <Loadable state={state}>
        {(d) => {
          const cohorts = new Map(d.cohorts.map((c) => [c.id, c.name]));
          return (
            <>
              <Card>
                <Table
                  empty={t('champions.empty')}
                  head={[t('common.name'), t('common.organisation'), t('common.district'), t('champions.cohort'), t('champions.certification'), t('champions.account'), t('champions.lastActivity')]}
                  rows={d.champions.map((c) => [
                    c.full_name, orgName(c.organisation_id), districtName(c.district_id), c.cohort_id ? cohorts.get(c.cohort_id) ?? '—' : '—',
                    <Badge key="c" tone={c.certification_status === 'certified' ? 'success' : 'neutral'}>{t(`certStatus.${c.certification_status}`)}</Badge>,
                    c.user_id ? t('champions.linked') : t('champions.notLinked'),
                    <span key="a" className={c.active ? '' : 'text-stone-400'}>{c.last_activity_at ? formatDate(c.last_activity_at, i18n.language) : '—'}{!c.active && ` · ${t('champions.inactive')}`}</span>,
                  ])}
                />
              </Card>
              <Modal isOpen={preview !== null} onClose={() => setPreview(null)} title={t('champions.import')} size="lg"
                footer={<Button loading={importing} disabled={!preview?.rows.length} onClick={() => runImport(d.cohorts)}>{t('champions.importN', { n: preview?.rows.length ?? 0 })}</Button>}>
                {preview && (
                  <div className="space-y-3 text-sm">
                    <p>{t('champions.ready', { n: preview.rows.length })}</p>
                    {preview.issues.length > 0 && (
                      <ul className="list-disc pl-5 text-danger">
                        {preview.issues.map((i, k) => <li key={k}>{t('champions.issue', { row: i.row, problem: t(`champions.problems.${i.message}`) })}</li>)}
                      </ul>
                    )}
                    <p className="text-stone-500">{t('champions.linkNote')}</p>
                  </div>
                )}
              </Modal>
            </>
          );
        }}
      </Loadable>
    </>
  );
}
