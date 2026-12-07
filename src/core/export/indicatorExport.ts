// Exports an indicator result to PDF or Excel. Both formats carry the same
// header: indicator, module, filters and when it was generated; and every
// export is written to the audit log (core_log_export) before the file is
// produced, so a failed audit write means no file.
//
// jspdf and exceljs are loaded only when an export is requested.

import { supabase } from '../../lib/supabase';
import type { IndicatorResponse } from '../indicators/api';

export interface ExportLabels {
  hidden: string;
  total: string;
  period: string;
  category: string;
  value: string;
  filters: string;
  generated: string;
  suppressedNote: string;
}

export interface ExportSheet {
  title: string;
  header: Array<[string, string]>;
  series: Array<[string, string | number]>;
  breakdown: Array<[string, string | number]>;
  note: string | null;
}

const show = (v: number | null, hidden: string) => (v === null ? hidden : v);

/** The content both formats share. Pure, so it is unit-tested. */
export function buildExportSheet(result: IndicatorResponse, module: string, labels: ExportLabels): ExportSheet {
  const f = result.filters;
  const filterText = [
    `${f.from} – ${f.to}`,
    f.countryId && `country=${f.countryId}`,
    f.districtId && `district=${f.districtId}`,
    f.organisationId && `organisation=${f.organisationId}`,
    f.disaggregateBy && `by=${f.disaggregateBy}`,
  ].filter(Boolean).join('; ');
  return {
    title: `${result.code} — ${result.name}`,
    header: [
      ['Module', module],
      [labels.filters, filterText],
      [labels.generated, result.generatedAt],
      [labels.total, String(show(result.value, labels.hidden))],
    ],
    series: result.series.map((c) => [c.label, show(c.value, labels.hidden)]),
    breakdown: result.breakdown.map((c) => [c.label, show(c.value, labels.hidden)]),
    note: result.suppressed ? labels.suppressedNote : null,
  };
}

export function exportFileName(result: IndicatorResponse, ext: 'pdf' | 'xlsx'): string {
  return `${result.code}_${result.filters.from}_${result.filters.to}.${ext}`;
}

async function logExport(module: string, result: IndicatorResponse, format: 'pdf' | 'xlsx') {
  const { error } = await supabase.rpc('core_log_export', {
    p_module: module,
    p_organisation_id: result.filters.organisationId ?? null,
    p_entity_type: 'indicator',
    p_details: { code: result.code, format, filters: result.filters },
  });
  if (error) throw error;
}

function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function exportIndicatorPdf(result: IndicatorResponse, module: string, labels: ExportLabels) {
  await logExport(module, result, 'pdf');
  const sheet = buildExportSheet(result, module, labels);
  const [{ default: jsPDF }, { default: autoTable }] = await Promise.all([import('jspdf'), import('jspdf-autotable')]);
  const doc = new jsPDF();
  doc.setFontSize(14);
  doc.text(sheet.title, 14, 18);
  autoTable(doc, { startY: 24, body: sheet.header, theme: 'plain' });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const after = () => ((doc as any).lastAutoTable?.finalY ?? 40) + 6;
  autoTable(doc, { startY: after(), head: [[labels.period, labels.value]], body: sheet.series });
  if (sheet.breakdown.length) {
    autoTable(doc, { startY: after(), head: [[labels.category, labels.value]], body: sheet.breakdown });
  }
  if (sheet.note) {
    doc.setFontSize(9);
    doc.text(sheet.note, 14, after());
  }
  download(doc.output('blob'), exportFileName(result, 'pdf'));
}

export async function exportIndicatorXlsx(result: IndicatorResponse, module: string, labels: ExportLabels) {
  await logExport(module, result, 'xlsx');
  const sheet = buildExportSheet(result, module, labels);
  const { default: ExcelJS } = await import('exceljs');
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(result.code);
  ws.addRow([sheet.title]).font = { bold: true, size: 13 };
  sheet.header.forEach((r) => ws.addRow(r));
  ws.addRow([]);
  ws.addRow([labels.period, labels.value]).font = { bold: true };
  sheet.series.forEach((r) => ws.addRow(r));
  if (sheet.breakdown.length) {
    ws.addRow([]);
    ws.addRow([labels.category, labels.value]).font = { bold: true };
    sheet.breakdown.forEach((r) => ws.addRow(r));
  }
  if (sheet.note) {
    ws.addRow([]);
    ws.addRow([sheet.note]).font = { italic: true };
  }
  ws.getColumn(1).width = 40;
  ws.getColumn(2).width = 20;
  const buffer = await wb.xlsx.writeBuffer();
  download(new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), exportFileName(result, 'xlsx'));
}
