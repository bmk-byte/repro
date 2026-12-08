// Indicator engine: validates a request, runs the registered source
// function, and protects small numbers before anything leaves the server.
//
// Pure TypeScript with no Deno APIs, so Vitest can test it
// (src/test/indicators.test.ts). The `indicators` Edge Function supplies the
// data ports and the caller's scope.

export interface IndicatorDefinition {
  code: string;
  module: string;
  name: string;
  type: 'count' | 'percentage' | 'ratio' | 'average' | 'sum';
  frequency: 'monthly' | 'quarterly' | 'annual' | 'per_cycle';
  unit: string | null;
  source_key: string;
  allowed_disaggregations: string[];
}

export interface IndicatorFilters {
  /** Inclusive, YYYY-MM-DD. */
  from: string;
  /** Inclusive, YYYY-MM-DD. */
  to: string;
  countryId?: string;
  districtId?: string;
  organisationId?: string;
  disaggregateBy?: string;
}

export interface Scope {
  /** Organisations the caller may see; 'all' for programme-wide roles. */
  organisationIds: string[] | 'all';
  /** Roles that may only ever see totals get small counts suppressed. */
  aggregateOnly: boolean;
}

export interface Cell {
  key: string;
  label: string;
  /** null when suppressed. */
  value: number | null;
  suppressed?: boolean;
}

export interface SourceResult {
  value: number | null;
  /** One cell per period (e.g. month), in order. */
  series: Cell[];
  /** One cell per category of filters.disaggregateBy, if requested. */
  breakdown: Cell[];
  /** Set by a source when it hid its own total (small denominator). */
  suppressed?: boolean;
}

export interface SourceContext<Ports> {
  filters: IndicatorFilters;
  scope: Scope;
  ports: Ports;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type SourceFn<Ports = any> = (ctx: SourceContext<Ports>) => Promise<SourceResult>;

export interface IndicatorResult extends SourceResult {
  code: string;
  name: string;
  unit: string | null;
  filters: IndicatorFilters;
  suppressed: boolean;
  generatedAt: string;
}

/** Counts from 1 to this minus 1 are hidden from aggregate-only roles. */
export const SUPPRESSION_THRESHOLD = 5;
const MAX_RANGE_DAYS = 366 * 5;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export class IndicatorRequestError extends Error {}

export function validateFilters(def: IndicatorDefinition, raw: unknown): IndicatorFilters {
  if (!raw || typeof raw !== 'object') throw new IndicatorRequestError('filters are required');
  const f = raw as Record<string, unknown>;
  const str = (k: string) => {
    const v = f[k];
    if (v === undefined || v === null || v === '') return undefined;
    if (typeof v !== 'string' || v.length > 100) throw new IndicatorRequestError(`${k} is invalid`);
    return v;
  };
  const from = str('from');
  const to = str('to');
  if (!from || !to || !DATE.test(from) || !DATE.test(to)) {
    throw new IndicatorRequestError('from and to must be dates (YYYY-MM-DD)');
  }
  const days = (Date.parse(to) - Date.parse(from)) / 86_400_000;
  if (Number.isNaN(days) || days < 0) throw new IndicatorRequestError('from must be on or before to');
  if (days > MAX_RANGE_DAYS) throw new IndicatorRequestError('the period may be at most five years');

  const disaggregateBy = str('disaggregateBy');
  if (disaggregateBy && !def.allowed_disaggregations.includes(disaggregateBy)) {
    throw new IndicatorRequestError(`${def.code} cannot be broken down by ${disaggregateBy}`);
  }
  return {
    from,
    to,
    countryId: str('countryId'),
    districtId: str('districtId'),
    organisationId: str('organisationId'),
    disaggregateBy,
  };
}

/** Refuses an organisation filter outside the caller's scope. */
export function checkScope(filters: IndicatorFilters, scope: Scope): void {
  if (
    filters.organisationId &&
    scope.organisationIds !== 'all' &&
    !scope.organisationIds.includes(filters.organisationId)
  ) {
    throw new IndicatorRequestError('You do not have access to that organisation');
  }
}

function anySuppressed(r: SourceResult): boolean {
  return r.suppressed === true || [...r.series, ...r.breakdown].some((c) => c.suppressed === true);
}

function suppressCell(cell: Cell): Cell {
  if (cell.value !== null && cell.value > 0 && cell.value < SUPPRESSION_THRESHOLD) {
    return { ...cell, value: null, suppressed: true };
  }
  return cell;
}

/**
 * Hides small counts so that nobody seeing only totals can single out a
 * survivor. Applies to count indicators; for percentages and the like the
 * source function is responsible for not returning a value built on a
 * small denominator.
 */
export function suppressSmallCounts(def: IndicatorDefinition, result: SourceResult): SourceResult & { suppressed: boolean } {
  if (def.type !== 'count') {
    // Percentages and averages hide themselves (see percentRows/averageRows).
    return { ...result, suppressed: anySuppressed(result) };
  }
  const series = result.series.map(suppressCell);
  const breakdown = result.breakdown.map(suppressCell);
  const total = suppressCell({ key: 'total', label: 'total', value: result.value });
  // If exactly one cell is hidden, it could be worked out from the total and
  // the other cells, so hide the next-smallest too.
  for (const cells of [series, breakdown]) {
    if (cells.filter((c) => c.suppressed).length === 1 && total.value !== null) {
      const next = cells
        .filter((c) => !c.suppressed && c.value !== null && c.value > 0)
        .sort((a, b) => (a.value as number) - (b.value as number))[0];
      if (next) {
        const i = cells.indexOf(next);
        cells[i] = { ...next, value: null, suppressed: true };
      }
    }
  }
  const suppressed = total.suppressed === true || [...series, ...breakdown].some((c) => c.suppressed);
  return { value: total.value, series, breakdown, suppressed };
}

export async function computeIndicator<Ports>(
  def: IndicatorDefinition,
  rawFilters: unknown,
  scope: Scope,
  registry: Record<string, SourceFn<Ports>>,
  ports: Ports,
  now: Date = new Date()
): Promise<IndicatorResult> {
  const filters = validateFilters(def, rawFilters);
  checkScope(filters, scope);
  const source = Object.prototype.hasOwnProperty.call(registry, def.source_key) ? registry[def.source_key] : undefined;
  if (!source) throw new Error(`No source function registered for ${def.source_key}`);
  const raw = await source({ filters, scope, ports });
  const shaped = scope.aggregateOnly ? suppressSmallCounts(def, raw) : { ...raw, suppressed: anySuppressed(raw) };
  return {
    code: def.code,
    name: def.name,
    unit: def.unit,
    filters,
    generatedAt: now.toISOString(),
    ...shaped,
  };
}

/** Every month from `from` to `to` inclusive, as YYYY-MM. */
export function monthsBetween(from: string, to: string): string[] {
  const out: string[] = [];
  let y = Number(from.slice(0, 4));
  let m = Number(from.slice(5, 7));
  const endY = Number(to.slice(0, 4));
  const endM = Number(to.slice(5, 7));
  while (y < endY || (y === endY && m <= endM)) {
    out.push(`${y}-${String(m).padStart(2, '0')}`);
    m++;
    if (m > 12) { m = 1; y++; }
  }
  return out;
}

/** Counts rows per month (zero-filled) and per category. */
export function countRows<Row>(
  rows: Row[],
  filters: IndicatorFilters,
  dateOf: (r: Row) => string,
  categoryOf?: (r: Row) => { key: string; label: string } | null
): SourceResult {
  const months = monthsBetween(filters.from, filters.to);
  const perMonth = new Map(months.map((mo) => [mo, 0]));
  const perCategory = new Map<string, Cell>();
  for (const row of rows) {
    const month = dateOf(row).slice(0, 7);
    if (perMonth.has(month)) perMonth.set(month, (perMonth.get(month) ?? 0) + 1);
    const cat = categoryOf?.(row);
    if (cat) {
      const cell = perCategory.get(cat.key) ?? { key: cat.key, label: cat.label, value: 0 };
      cell.value = (cell.value ?? 0) + 1;
      perCategory.set(cat.key, cell);
    }
  }
  return {
    value: rows.length,
    series: months.map((mo) => ({ key: mo, label: mo, value: perMonth.get(mo) ?? 0 })),
    breakdown: [...perCategory.values()].sort((a, b) => (b.value ?? 0) - (a.value ?? 0)),
  };
}

export interface Category {
  key: string;
  label: string;
}

/** Smallest denominator a percentage or average may rest on for aggregate-only roles. */
export const MIN_DENOMINATOR = SUPPRESSION_THRESHOLD;

function bucketed<Row>(
  rows: Row[],
  filters: IndicatorFilters,
  dateOf: (r: Row) => string,
  categoriesOf?: (r: Row) => Category[]
) {
  const months = monthsBetween(filters.from, filters.to);
  const perMonth = new Map<string, Row[]>(months.map((mo) => [mo, []]));
  const perCategory = new Map<string, { label: string; rows: Row[] }>();
  for (const row of rows) {
    perMonth.get(dateOf(row).slice(0, 7))?.push(row);
    for (const cat of categoriesOf?.(row) ?? []) {
      const entry = perCategory.get(cat.key) ?? { label: cat.label, rows: [] };
      entry.rows.push(row);
      perCategory.set(cat.key, entry);
    }
  }
  return { months, perMonth, perCategory };
}

/**
 * Counts rows per month and per category. weightOf adds a number per row
 * (e.g. a headcount); distinctKeyOf counts each key once (e.g. survivors).
 * A row may fall in several categories (e.g. a meeting with two actor types).
 */
export function tallyRows<Row>(
  rows: Row[],
  filters: IndicatorFilters,
  opts: {
    dateOf: (r: Row) => string;
    weightOf?: (r: Row) => number;
    distinctKeyOf?: (r: Row) => string;
    categoriesOf?: (r: Row) => Category[];
  }
): SourceResult {
  const measure = (subset: Row[]) =>
    opts.distinctKeyOf
      ? new Set(subset.map(opts.distinctKeyOf)).size
      : subset.reduce((sum, r) => sum + (opts.weightOf ? opts.weightOf(r) : 1), 0);
  const { months, perMonth, perCategory } = bucketed(rows, filters, opts.dateOf, opts.categoriesOf);
  return {
    value: measure(rows),
    series: months.map((mo) => ({ key: mo, label: mo, value: measure(perMonth.get(mo) ?? []) })),
    breakdown: [...perCategory.entries()]
      .map(([key, e]) => ({ key, label: e.label, value: measure(e.rows) }))
      .sort((a, b) => (b.value ?? 0) - (a.value ?? 0)),
  };
}

const round1 = (n: number) => Math.round(n * 10) / 10;

function ratioCell(key: string, label: string, n: number, value: number, minDenominator: number): Cell {
  if (n === 0) return { key, label, value: null };
  if (n < minDenominator) return { key, label, value: null, suppressed: true };
  return { key, label, value: round1(value) };
}

/** Share of rows (in %) for which hit() holds. Hidden below minDenominator rows. */
export function percentRows<Row>(
  rows: Row[],
  filters: IndicatorFilters,
  opts: {
    dateOf: (r: Row) => string;
    hit: (r: Row) => boolean;
    categoriesOf?: (r: Row) => Category[];
    minDenominator: number;
  }
): SourceResult {
  const cell = (key: string, label: string, subset: Row[]) =>
    ratioCell(key, label, subset.length, subset.length ? (100 * subset.filter(opts.hit).length) / subset.length : 0, opts.minDenominator);
  const { months, perMonth, perCategory } = bucketed(rows, filters, opts.dateOf, opts.categoriesOf);
  const total = cell('total', 'total', rows);
  return {
    value: total.value,
    series: months.map((mo) => cell(mo, mo, perMonth.get(mo) ?? [])),
    breakdown: [...perCategory.entries()].map(([key, e]) => cell(key, e.label, e.rows)),
    suppressed: total.suppressed === true,
  };
}

/** Mean of valueOf over rows where it is a number. Hidden below minDenominator values. */
export function averageRows<Row>(
  rows: Row[],
  filters: IndicatorFilters,
  opts: {
    dateOf: (r: Row) => string;
    valueOf: (r: Row) => number | null;
    categoriesOf?: (r: Row) => Category[];
    minDenominator: number;
  }
): SourceResult {
  const valued = rows.filter((r) => typeof opts.valueOf(r) === 'number');
  const cell = (key: string, label: string, subset: Row[]) =>
    ratioCell(key, label, subset.length,
      subset.length ? subset.reduce((s, r) => s + (opts.valueOf(r) as number), 0) / subset.length : 0, opts.minDenominator);
  const { months, perMonth, perCategory } = bucketed(valued, filters, opts.dateOf, opts.categoriesOf);
  const total = cell('total', 'total', valued);
  return {
    value: total.value,
    suppressed: total.suppressed === true,
    series: months.map((mo) => cell(mo, mo, perMonth.get(mo) ?? [])),
    breakdown: [...perCategory.entries()].map(([key, e]) => cell(key, e.label, e.rows)),
  };
}
