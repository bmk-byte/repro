import { describe, it, expect, vi } from 'vitest';
import { buildExportSheet, exportFileName } from './indicatorExport';
import type { IndicatorResponse } from '../indicators/api';

vi.mock('../../lib/supabase', () => ({ supabase: {} }));

const LABELS = {
  hidden: '<5', total: 'Total', period: 'Period', category: 'Category', value: 'Value',
  filters: 'Filters', generated: 'Generated', suppressedNote: 'Small numbers hidden',
};

const result: IndicatorResponse = {
  code: 'REPRO-DEMO-1',
  name: 'Approved cases per month',
  unit: 'cases',
  filters: { from: '2026-01-01', to: '2026-03-31', countryId: 'ug', disaggregateBy: 'country' },
  value: 8,
  series: [
    { key: '2026-01', label: '2026-01', value: 6 },
    { key: '2026-02', label: '2026-02', value: null, suppressed: true },
  ],
  breakdown: [{ key: 'ug', label: 'Uganda', value: 8 }],
  suppressed: true,
  generatedAt: '2026-12-07T00:00:00.000Z',
  targets: [],
  baselines: [],
};

describe('buildExportSheet', () => {
  it('carries the module, filters and generation time in the header', () => {
    const sheet = buildExportSheet(result, 'repropulse', LABELS);
    expect(sheet.title).toBe('REPRO-DEMO-1 — Approved cases per month');
    expect(sheet.header).toEqual([
      ['Module', 'repropulse'],
      ['Filters', '2026-01-01 – 2026-03-31; country=ug; by=country'],
      ['Generated', '2026-12-07T00:00:00.000Z'],
      ['Total', '8'],
    ]);
  });

  it('exports hidden numbers as hidden, never as zero, and says so', () => {
    const sheet = buildExportSheet(result, 'repropulse', LABELS);
    expect(sheet.series).toEqual([['2026-01', 6], ['2026-02', '<5']]);
    expect(sheet.note).toBe('Small numbers hidden');
  });

  it('names files by indicator and period', () => {
    expect(exportFileName(result, 'xlsx')).toBe('REPRO-DEMO-1_2026-01-01_2026-03-31.xlsx');
  });
});
