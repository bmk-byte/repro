// Sawa Sawa Champions: source functions for the 16 indicators (brief §2.7).
//
// Each source asks the database for the minimal rows it needs
// (public.ssc_indicator_rows, service role only: dates, categories and
// yes/no flags, never names or contacts) for the organisations in the
// caller's scope, and aggregates them here. Only totals leave the
// Edge Function. Pure TypeScript, tested in src/test/db/ssc/indicators.test.ts
// against real rows from the migrations.

import {
  MIN_DENOMINATOR,
  averageRows,
  percentRows,
  tallyRows,
  type Category,
  type IndicatorFilters,
  type Scope,
  type SourceFn,
} from './engine.ts';

export type SscRow = Record<string, unknown>;

export interface SawasawaPorts {
  /**
   * Calls ssc_indicator_rows(source, from, to, organisations). A null
   * organisation list means every organisation.
   */
  rows(source: string, args: { from: string; to: string; organisationIds: string[] | null }): Promise<SscRow[]>;
}

const str = (r: SscRow, k: string): string | null => {
  const v = r[k];
  return v === null || v === undefined ? null : String(v);
};
const bool = (r: SscRow, k: string) => r[k] === true;
const num = (r: SscRow, k: string): number | null => {
  const v = r[k];
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
const dateOf = (r: SscRow) => str(r, 'date') ?? '';

/** Labels for coded categories. Unknown codes show as themselves. */
const LABELS: Record<string, string> = {
  female: 'Female', male: 'Male', intersex: 'Intersex', not_stated: 'Not stated',
  under_15: 'Under 15', '15_19': '15–19', '20_24': '20–24', '25_49': '25–49', '50_plus': '50+',
  health: 'Health', legal: 'Legal', psychosocial: 'Psychosocial', protection: 'Protection',
  local_government: 'Local government', health_workers: 'Health workers', justice_actors: 'Justice actors',
  community_representatives: 'Community representatives',
  informal: 'Informal', registered: 'Registered', under_mou: 'Under MOU',
  health_facility: 'Health facility', justice_sector: 'Justice sector', cso_ngo: 'CSO / NGO',
  community_leaders: 'Community leaders', private_sector: 'Private sector', other: 'Other',
  cash: 'Cash', in_kind: 'In kind',
};
const coded = (code: string | null): Category => ({ key: code ?? 'unknown', label: code ? LABELS[code] ?? code : 'Unknown' });
const named = (id: string | null, label: string | null): Category => ({ key: id ?? 'unknown', label: label ?? 'Unknown' });

/** How each disaggregation reads a row. Returns one or more categories. */
const DIMENSIONS: Record<string, (r: SscRow) => Category[]> = {
  organisation: (r) => [named(str(r, 'organisation_id'), str(r, 'organisation'))],
  country: (r) => [named(str(r, 'country_id'), str(r, 'country'))],
  district: (r) => [named(str(r, 'district_id'), str(r, 'district'))],
  cohort: (r) => [named(str(r, 'cohort_id'), str(r, 'cohort'))],
  case_type: (r) => [named(str(r, 'case_type'), str(r, 'case_type_label'))],
  sex: (r) => [coded(str(r, 'sex'))],
  age_band: (r) => [coded(str(r, 'age_band'))],
  service_type: (r) => [coded(str(r, 'service_type'))],
  status: (r) => [coded(str(r, 'status'))],
  counterpart_type: (r) => [coded(str(r, 'counterpart_type'))],
  type: (r) => [coded(str(r, 'type'))],
  actor_type: (r) => (Array.isArray(r.actor_types) ? (r.actor_types as string[]) : []).map((a) => coded(a)),
};

function categoriesFor(filters: IndicatorFilters) {
  const dim = filters.disaggregateBy;
  return dim && DIMENSIONS[dim] ? DIMENSIONS[dim] : undefined;
}

/** The organisations to ask for: the caller's scope, narrowed by the filter. */
export function organisationsFor(filters: IndicatorFilters, scope: Scope): string[] | null {
  if (filters.organisationId) return [filters.organisationId];
  return scope.organisationIds === 'all' ? null : scope.organisationIds;
}

/** District and country filters apply to rows that carry them. */
function applyPlaceFilters(rows: SscRow[], filters: IndicatorFilters): SscRow[] {
  return rows.filter(
    (r) =>
      (!filters.districtId || !('district_id' in r) || r.district_id === filters.districtId) &&
      (!filters.countryId || !('country_id' in r) || r.country_id === filters.countryId)
  );
}

async function fetchRows(source: string, ctx: Parameters<SourceFn<{ sawasawa: SawasawaPorts }>>[0]) {
  const organisationIds = organisationsFor(ctx.filters, ctx.scope);
  if (organisationIds && organisationIds.length === 0) return [];
  const rows = await ctx.ports.sawasawa.rows(source, { from: ctx.filters.from, to: ctx.filters.to, organisationIds });
  return applyPlaceFilters(rows, ctx.filters);
}

const minDenominator = (scope: Scope) => (scope.aggregateOnly ? MIN_DENOMINATOR : 1);

type Ports = { sawasawa: SawasawaPorts };

export const SAWASAWA_SOURCES: Record<string, SourceFn<Ports>> = {
  // SSC-O1-1: champions certified (once each), by certification date.
  'ssc.certified': async (ctx) =>
    tallyRows(await fetchRows('ssc.certified', ctx), ctx.filters, {
      dateOf, distinctKeyOf: (r) => str(r, 'champion_id') ?? '', categoriesOf: categoriesFor(ctx.filters),
    }),

  // SSC-O2-1: cases identified in the period that are documented.
  'ssc.cases_documented': async (ctx) =>
    tallyRows((await fetchRows('ssc.cases_documented', ctx)).filter((r) => bool(r, 'documented')), ctx.filters, {
      dateOf, categoriesOf: categoriesFor(ctx.filters),
    }),

  // SSC-O2-2: survivors (once each) whose case had a counted response within 48h.
  'ssc.rr_within_48h': async (ctx) =>
    tallyRows((await fetchRows('ssc.rr_within_48h', ctx)).filter((r) => bool(r, 'within_48h')), ctx.filters, {
      dateOf, distinctKeyOf: (r) => str(r, 'survivor_key') ?? '', categoriesOf: categoriesFor(ctx.filters),
    }),

  // SSC-O2-3: referrals made.
  'ssc.referrals': async (ctx) =>
    tallyRows(await fetchRows('ssc.referrals', ctx), ctx.filters, { dateOf, categoriesOf: categoriesFor(ctx.filters) }),

  // SSC-O2-4: % of cases identified in the period with complete case management.
  'ssc.case_completeness': async (ctx) =>
    percentRows(await fetchRows('ssc.case_completeness', ctx), ctx.filters, {
      dateOf, hit: (r) => bool(r, 'complete'), categoriesOf: categoriesFor(ctx.filters), minDenominator: minDenominator(ctx.scope),
    }),

  // SSC-O2-5: average days from identification to first legal or medical service.
  'ssc.time_to_service': async (ctx) =>
    averageRows(await fetchRows('ssc.time_to_service', ctx), ctx.filters, {
      dateOf, valueOf: (r) => num(r, 'days_to_service'), categoriesOf: categoriesFor(ctx.filters), minDenominator: minDenominator(ctx.scope),
    }),

  // SSC-O3-1: dialogues held.
  'ssc.sessions': async (ctx) =>
    tallyRows(await fetchRows('ssc.sessions', ctx), ctx.filters, { dateOf, categoriesOf: categoriesFor(ctx.filters) }),

  // SSC-O3-2: people reached (headcounts plus named attendees).
  'ssc.reached': async (ctx) =>
    tallyRows(await fetchRows('ssc.reached', ctx), ctx.filters, {
      dateOf, weightOf: (r) => num(r, 'n') ?? 0, categoriesOf: categoriesFor(ctx.filters),
    }),

  // SSC-O3-3: meetings with minutes or action points; one per actor type present.
  'ssc.meetings_with_minutes': async (ctx) =>
    tallyRows(await fetchRows('ssc.meetings_with_minutes', ctx), ctx.filters, { dateOf, categoriesOf: categoriesFor(ctx.filters) }),

  // SSC-O3-4: % of respondents who passed (3+ services correct and can explain access).
  'ssc.survey_awareness': async (ctx) =>
    percentRows(await fetchRows('ssc.survey_awareness', ctx), ctx.filters, {
      dateOf, hit: (r) => bool(r, 'passed'), categoriesOf: categoriesFor(ctx.filters), minDenominator: minDenominator(ctx.scope),
    }),

  // SSC-O4-1: entities registered or under MOU at the end of the period.
  'ssc.entities_recognised': async (ctx) =>
    pointInTime(tallyRows(await fetchRows('ssc.entities_recognised', ctx), ctx.filters, { dateOf, categoriesOf: categoriesFor(ctx.filters) })),

  // SSC-O4-2: SSCs and entities (once each) with a partnership by the end of the period.
  'ssc.partnerships': async (ctx) =>
    pointInTime(tallyRows(await fetchRows('ssc.partnerships', ctx), ctx.filters, {
      dateOf, distinctKeyOf: (r) => str(r, 'holder') ?? '', categoriesOf: categoriesFor(ctx.filters),
    })),

  // SSC-O4-3: champions (once each) who completed advanced leadership training.
  'ssc.leadership_completed': async (ctx) =>
    tallyRows(await fetchRows('ssc.leadership_completed', ctx), ctx.filters, {
      dateOf, distinctKeyOf: (r) => str(r, 'champion_id') ?? '', categoriesOf: categoriesFor(ctx.filters),
    }),

  // SSC-O4-4: % of entities that ran an activity independently in the period.
  'ssc.entities_independent': async (ctx) =>
    percentRows(await fetchRows('ssc.entities_independent', ctx), ctx.filters, {
      dateOf, hit: (r) => bool(r, 'independent'), categoriesOf: categoriesFor(ctx.filters), minDenominator: minDenominator(ctx.scope),
    }),

  // SSC-O4-5: UGX mobilised from outside core funding.
  'ssc.resources_local': async (ctx) =>
    tallyRows(await fetchRows('ssc.resources_local', ctx), ctx.filters, {
      dateOf, weightOf: (r) => num(r, 'amount_ugx') ?? 0, categoriesOf: categoriesFor(ctx.filters),
    }),

  // SSC-O4-6: % of certified champions active at the end of the period.
  'ssc.retention': async (ctx) =>
    percentRows(await fetchRows('ssc.retention', ctx), ctx.filters, {
      dateOf, hit: (r) => bool(r, 'active'), categoriesOf: categoriesFor(ctx.filters), minDenominator: minDenominator(ctx.scope),
    }),
};

/**
 * Stock indicators ("at the end of the period") have no meaningful monthly
 * series: rows are dated when the status began, possibly before the period.
 */
function pointInTime<T extends { series: unknown[] }>(result: T): T {
  return { ...result, series: [] };
}

export interface RoleGrant {
  role: string;
  organisation_id: string | null;
}

const PROGRAMME_WIDE = new Set(['coordinator', 'programme_officer', 'me_officer']);

/**
 * Who sees which Sawa Sawa totals (brief §2.1). Returns null for someone with
 * no Sawa Sawa role. The widest grant wins; exact numbers beat hidden ones.
 *   coordinator, programme officer, M&E officer: every organisation, exact
 *   partner supervisor: their organisation(s), exact
 *   viewer: every organisation, small numbers hidden
 *   SSC: their organisation, small numbers hidden
 */
export function resolveSawasawaScope(grants: RoleGrant[]): Scope | null {
  if (grants.some((g) => PROGRAMME_WIDE.has(g.role))) return { organisationIds: 'all', aggregateOnly: false };
  const supervised = grants.filter((g) => g.role === 'partner_supervisor' && g.organisation_id).map((g) => g.organisation_id as string);
  const viewer = grants.some((g) => g.role === 'viewer');
  if (supervised.length > 0 && !viewer) return { organisationIds: [...new Set(supervised)], aggregateOnly: false };
  if (viewer) return { organisationIds: 'all', aggregateOnly: true };
  const own = grants.filter((g) => g.role === 'ssc' && g.organisation_id).map((g) => g.organisation_id as string);
  if (own.length > 0) return { organisationIds: [...new Set(own)], aggregateOnly: true };
  return null;
}
