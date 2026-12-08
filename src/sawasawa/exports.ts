// Sawa Sawa report packs (brief §2.8): monthly, quarterly and annual, in PDF
// and Excel. Built only from indicator totals (never rows), and every
// download is written to the audit log first: if that fails, no file.

import { fetchIndicator, pickBaseline, pickTarget, type IndicatorFilters, type IndicatorResponse } from '../core/indicators/api';
import { logExport } from './data/api';

export type PackKind = 'monthly' | 'quarterly' | 'annual';

/** Indicator codes by reporting frequency (brief §2.7). */
export const SSC_INDICATORS: { code: string; frequency: 'monthly' | 'quarterly' | 'annual' | 'per_cycle' }[] = [
  { code: 'SSC-O1-1', frequency: 'per_cycle' },
  { code: 'SSC-O2-1', frequency: 'monthly' },
  { code: 'SSC-O2-2', frequency: 'monthly' },
  { code: 'SSC-O2-3', frequency: 'monthly' },
  { code: 'SSC-O2-4', frequency: 'quarterly' },
  { code: 'SSC-O2-5', frequency: 'annual' },
  { code: 'SSC-O3-1', frequency: 'monthly' },
  { code: 'SSC-O3-2', frequency: 'monthly' },
  { code: 'SSC-O3-3', frequency: 'quarterly' },
  { code: 'SSC-O3-4', frequency: 'annual' },
  { code: 'SSC-O4-1', frequency: 'annual' },
  { code: 'SSC-O4-2', frequency: 'annual' },
  { code: 'SSC-O4-3', frequency: 'annual' },
  { code: 'SSC-O4-4', frequency: 'annual' },
  { code: 'SSC-O4-5', frequency: 'annual' },
  { code: 'SSC-O4-6', frequency: 'annual' },
];

/** Which indicators a pack contains: a quarterly pack includes the monthly ones, an annual pack all. */
export function packCodes(kind: PackKind): string[] {
  const include: Record<PackKind, string[]> = {
    monthly: ['monthly'],
    quarterly: ['monthly', 'quarterly'],
    annual: ['monthly', 'quarterly', 'annual', 'per_cycle'],
  };
  return SSC_INDICATORS.filter((i) => include[kind].includes(i.frequency)).map((i) => i.code);
}

export interface PackLabels {
  title: string;
  period: string;
  generated: string;
  indicator: string;
  value: string;
  target: string;
  baseline: string;
  hidden: string;
  category: string;
  suppressedNote: string;
}

export interface PackRow {
  code: string;
  name: string;
  value: string | number;
  unit: string;
  target: string | number;
  baseline: string | number;
}

/** The summary table every pack starts with. Pure, so it is unit-tested. */
export function buildPackRows(results: IndicatorResponse[], filters: IndicatorFilters, labels: Pick<PackLabels, 'hidden'>): PackRow[] {
  return results.map((r) => ({
    code: r.code,
    name: r.name,
    value: r.value === null ? labels.hidden : r.value,
    unit: r.unit ?? '',
    target: pickTarget(r.targets, filters)?.target_value ?? '—',
    baseline: pickBaseline(r.baselines, filters)?.baseline_value ?? '—',
  }));
}

function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function exportPack(kind: PackKind, filters: IndicatorFilters, format: 'pdf' | 'xlsx', labels: PackLabels) {
  const codes = packCodes(kind);
  const results = await Promise.all(codes.map((code) => fetchIndicator(code, filters)));
  // Audit first: no record, no file.
  await logExport('ssc_report_pack', filters.organisationId ?? null, { kind, format, filters, codes });

  const rows = buildPackRows(results, filters, labels);
  const generated = new Date().toISOString();
  const name = `sawasawa_${kind}_${filters.from}_${filters.to}.${format}`;
  const anySuppressed = results.some((r) => r.suppressed);

  if (format === 'pdf') {
    const [{ default: jsPDF }, { default: autoTable }] = await Promise.all([import('jspdf'), import('jspdf-autotable')]);
    const doc = new jsPDF();
    doc.setFontSize(14);
    doc.text(labels.title, 14, 18);
    doc.setFontSize(10);
    doc.text(`${labels.period}: ${filters.from} – ${filters.to}`, 14, 25);
    doc.text(`${labels.generated}: ${generated}`, 14, 30);
    autoTable(doc, {
      startY: 36,
      head: [[labels.indicator, '', labels.value, labels.target, labels.baseline]],
      body: rows.map((r) => [r.code, r.name, `${r.value} ${r.unit}`.trim(), String(r.target), String(r.baseline)]),
      styles: { fontSize: 8 },
    });
    for (const r of results.filter((x) => x.breakdown.length > 0)) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const y = ((doc as any).lastAutoTable?.finalY ?? 40) + 8;
      autoTable(doc, {
        startY: y,
        head: [[`${r.code} — ${labels.category}`, labels.value]],
        body: r.breakdown.map((c) => [c.label, c.value === null ? labels.hidden : String(c.value)]),
        styles: { fontSize: 8 },
      });
    }
    if (anySuppressed) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const y = ((doc as any).lastAutoTable?.finalY ?? 40) + 8;
      doc.setFontSize(8);
      doc.text(labels.suppressedNote, 14, y);
    }
    download(doc.output('blob'), name);
    return;
  }

  const { default: ExcelJS } = await import('exceljs');
  const wb = new ExcelJS.Workbook();
  const summary = wb.addWorksheet('Summary');
  summary.addRow([labels.title]).font = { bold: true, size: 13 };
  summary.addRow([labels.period, `${filters.from} – ${filters.to}`]);
  summary.addRow([labels.generated, generated]);
  summary.addRow([]);
  summary.addRow([labels.indicator, '', labels.value, 'Unit', labels.target, labels.baseline]).font = { bold: true };
  rows.forEach((r) => summary.addRow([r.code, r.name, r.value, r.unit, r.target, r.baseline]));
  if (anySuppressed) summary.addRow([labels.suppressedNote]).font = { italic: true };
  summary.getColumn(2).width = 60;
  for (const r of results) {
    const ws = wb.addWorksheet(r.code);
    ws.addRow([`${r.code} — ${r.name}`]).font = { bold: true };
    ws.addRow([]);
    ws.addRow([labels.period, labels.value]).font = { bold: true };
    r.series.forEach((c) => ws.addRow([c.label, c.value === null ? labels.hidden : c.value]));
    if (r.breakdown.length) {
      ws.addRow([]);
      ws.addRow([labels.category, labels.value]).font = { bold: true };
      r.breakdown.forEach((c) => ws.addRow([c.label, c.value === null ? labels.hidden : c.value]));
    }
    ws.getColumn(1).width = 40;
  }
  const buffer = await wb.xlsx.writeBuffer();
  download(new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), name);
}
