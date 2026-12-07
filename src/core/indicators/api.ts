// Client for the `indicators` Edge Function. The browser never receives rows,
// only totals calculated on the server (supabase/functions/indicators).

import { supabase } from '../../lib/supabase';

export interface IndicatorCell {
  key: string;
  label: string;
  /** null when hidden to protect small numbers. */
  value: number | null;
  suppressed?: boolean;
}

export interface IndicatorFilters {
  from: string;
  to: string;
  countryId?: string;
  districtId?: string;
  organisationId?: string;
  disaggregateBy?: string;
}

export interface IndicatorTarget {
  organisation_id: string | null;
  country_id: string | null;
  period_start: string;
  period_end: string;
  target_value: number;
}

export interface IndicatorBaseline {
  organisation_id: string | null;
  country_id: string | null;
  baseline_value: number;
  baseline_date: string;
}

export interface IndicatorResponse {
  code: string;
  name: string;
  unit: string | null;
  filters: IndicatorFilters;
  value: number | null;
  series: IndicatorCell[];
  breakdown: IndicatorCell[];
  suppressed: boolean;
  generatedAt: string;
  targets: IndicatorTarget[];
  baselines: IndicatorBaseline[];
}

export async function fetchIndicator(code: string, filters: IndicatorFilters): Promise<IndicatorResponse> {
  const { data, error } = await supabase.functions.invoke('indicators', { body: { code, filters } });
  if (error) throw error;
  return data as IndicatorResponse;
}

/**
 * The target that applies to these filters: the most specific one
 * (organisation and country match) whose period overlaps the filter period.
 */
export function pickTarget(targets: IndicatorTarget[], filters: IndicatorFilters): IndicatorTarget | null {
  const matching = targets.filter(
    (t) =>
      t.period_start <= filters.to &&
      t.period_end >= filters.from &&
      (t.organisation_id === null || t.organisation_id === filters.organisationId) &&
      (t.country_id === null || t.country_id === filters.countryId)
  );
  const specificity = (t: IndicatorTarget) => (t.organisation_id ? 2 : 0) + (t.country_id ? 1 : 0);
  return matching.sort((a, b) => specificity(b) - specificity(a))[0] ?? null;
}

export function pickBaseline(baselines: IndicatorBaseline[], filters: IndicatorFilters): IndicatorBaseline | null {
  const matching = baselines.filter(
    (b) =>
      (b.organisation_id === null || b.organisation_id === filters.organisationId) &&
      (b.country_id === null || b.country_id === filters.countryId)
  );
  const specificity = (b: IndicatorBaseline) => (b.organisation_id ? 2 : 0) + (b.country_id ? 1 : 0);
  return matching.sort((a, b) => specificity(b) - specificity(a))[0] ?? null;
}
