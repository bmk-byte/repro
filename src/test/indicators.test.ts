import { describe, it, expect } from 'vitest';
import {
  computeIndicator,
  monthsBetween,
  suppressSmallCounts,
  validateFilters,
  IndicatorRequestError,
  type IndicatorDefinition,
  type Scope,
} from '../../supabase/functions/_shared/indicators/engine';
import { REGISTRY, type IndicatorPorts, type ApprovedCaseRow } from '../../supabase/functions/_shared/indicators/registry';

const DEMO: IndicatorDefinition = {
  code: 'REPRO-DEMO-1',
  module: 'repropulse',
  name: 'Approved cases per month',
  type: 'count',
  frequency: 'monthly',
  unit: 'cases',
  source_key: 'repropulse.approved_cases',
  allowed_disaggregations: ['country'],
};

const FULL: Scope = { organisationIds: 'all', aggregateOnly: false };
const VIEWER: Scope = { organisationIds: [], aggregateOnly: true };
const NOW = new Date('2026-12-07T00:00:00Z');

const row = (date: string, country: string): ApprovedCaseRow => ({ created_at: `${date}T10:00:00Z`, country_id: country, country_name: country.toUpperCase() });

// A hand-countable fixture: Jan 6 (ug 5, ke 1), Feb 0, Mar 2 (ug 2).
const FIXTURE = [
  ...Array.from({ length: 5 }, () => row('2026-01-10', 'ug')),
  row('2026-01-20', 'ke'),
  row('2026-03-01', 'ug'),
  row('2026-03-31', 'ug'),
];

function ports(rows = FIXTURE) {
  const calls: unknown[] = [];
  const p: IndicatorPorts = {
    repropulse: {
      approvedCases: async (args) => {
        calls.push(args);
        return rows.filter((r) => (!args.countryId || r.country_id === args.countryId));
      },
    },
    sawasawa: { rows: async () => [] },
  };
  return { p, calls };
}

describe('REPRO-DEMO-1 (approved cases per month)', () => {
  it('matches a hand count, zero-filling empty months', async () => {
    const result = await computeIndicator(DEMO, { from: '2026-01-01', to: '2026-03-31' }, FULL, REGISTRY, ports().p, NOW);
    expect(result.value).toBe(8);
    expect(result.series.map((c) => [c.key, c.value])).toEqual([
      ['2026-01', 6],
      ['2026-02', 0],
      ['2026-03', 2],
    ]);
    expect(result.suppressed).toBe(false);
    expect(result.generatedAt).toBe('2026-12-07T00:00:00.000Z');
  });

  it('breaks down by country when asked', async () => {
    const result = await computeIndicator(DEMO, { from: '2026-01-01', to: '2026-03-31', disaggregateBy: 'country' }, FULL, REGISTRY, ports().p);
    expect(result.breakdown).toEqual([
      { key: 'ug', label: 'UG', value: 7 },
      { key: 'ke', label: 'KE', value: 1 },
    ]);
  });

  it('passes the country filter to the data source', async () => {
    const { p, calls } = ports();
    const result = await computeIndicator(DEMO, { from: '2026-01-01', to: '2026-03-31', countryId: 'ke' }, FULL, REGISTRY, p);
    expect(calls).toEqual([{ from: '2026-01-01', to: '2026-03-31', countryId: 'ke' }]);
    expect(result.value).toBe(1);
  });

  it('hides small counts from aggregate-only roles', async () => {
    const result = await computeIndicator(DEMO, { from: '2026-01-01', to: '2026-03-31', disaggregateBy: 'country' }, VIEWER, REGISTRY, ports().p);
    expect(result.suppressed).toBe(true);
    // March (2) is hidden; February is a true zero and stays visible.
    expect(result.series.find((c) => c.key === '2026-03')).toMatchObject({ value: null, suppressed: true });
    expect(result.series.find((c) => c.key === '2026-02')).toMatchObject({ value: 0 });
    // Kenya (1) is hidden, and so is Uganda, or Kenya = total - Uganda.
    expect(result.breakdown.every((c) => c.value === null)).toBe(true);
    expect(result.value).toBe(8);
  });
});

describe('suppressSmallCounts', () => {
  it('hides a small total too', () => {
    const r = suppressSmallCounts(DEMO, { value: 3, series: [{ key: 'a', label: 'a', value: 3 }], breakdown: [] });
    expect(r.value).toBeNull();
    expect(r.suppressed).toBe(true);
  });

  it('leaves non-count indicators to their source function', () => {
    const r = suppressSmallCounts({ ...DEMO, type: 'percentage' }, { value: 2, series: [], breakdown: [] });
    expect(r).toEqual({ value: 2, series: [], breakdown: [], suppressed: false });
  });
});

describe('request validation', () => {
  const bad = async (filters: unknown, scope: Scope = FULL) =>
    computeIndicator(DEMO, filters, scope, REGISTRY, ports().p).catch((e) => e);

  it('rejects bad periods', async () => {
    expect(await bad(undefined)).toBeInstanceOf(IndicatorRequestError);
    expect(await bad({ from: '2026-1-1', to: '2026-03-31' })).toBeInstanceOf(IndicatorRequestError);
    expect(await bad({ from: '2026-04-01', to: '2026-03-31' })).toBeInstanceOf(IndicatorRequestError);
    expect(await bad({ from: '2010-01-01', to: '2026-03-31' })).toBeInstanceOf(IndicatorRequestError);
  });

  it('rejects breakdowns the indicator does not allow', async () => {
    expect((await bad({ from: '2026-01-01', to: '2026-03-31', disaggregateBy: 'sex' })).message).toMatch(/cannot be broken down by sex/);
  });

  it('rejects an organisation outside the caller’s scope', async () => {
    const err = await bad({ from: '2026-01-01', to: '2026-03-31', organisationId: 'org-b' }, { organisationIds: ['org-a'], aggregateOnly: false });
    expect(err.message).toMatch(/do not have access/);
  });

  it('refuses source keys that are not registered, including inherited object keys', async () => {
    const err = await computeIndicator({ ...DEMO, source_key: 'toString' }, { from: '2026-01-01', to: '2026-01-31' }, FULL, REGISTRY, ports().p).catch((e) => e);
    expect(err.message).toMatch(/No source function/);
  });

  it('normalises empty optional filters away', () => {
    expect(validateFilters(DEMO, { from: '2026-01-01', to: '2026-01-31', countryId: '' })).toEqual({
      from: '2026-01-01', to: '2026-01-31', countryId: undefined, districtId: undefined, organisationId: undefined, disaggregateBy: undefined,
    });
  });
});

describe('monthsBetween', () => {
  it('crosses year boundaries', () => {
    expect(monthsBetween('2026-11-15', '2027-02-01')).toEqual(['2026-11', '2026-12', '2027-01', '2027-02']);
  });
});
