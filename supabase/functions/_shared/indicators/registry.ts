// Source functions for indicators, keyed by core_indicators.source_key.
// Each takes the validated filters, the caller's scope and a data port, and
// returns totals only. Ports are interfaces so each source can be tested with
// fixtures (src/test/indicators.test.ts).
//
// Modules add their sources here.

import { countRows, type SourceFn } from './engine.ts';
import { SAWASAWA_SOURCES, type SawasawaPorts } from './sawasawa.ts';

export interface ApprovedCaseRow {
  created_at: string;
  country_id: string | null;
  country_name: string | null;
}

export interface RepropulsePorts {
  /**
   * Approved cases submitted in [from, to], optionally in one country. Runs
   * as the caller, so RePropulse's own row-level security still applies.
   */
  approvedCases(args: { from: string; to: string; countryId?: string }): Promise<ApprovedCaseRow[]>;
}

export interface IndicatorPorts {
  repropulse: RepropulsePorts;
  sawasawa: SawasawaPorts;
}

export const REGISTRY: Record<string, SourceFn<IndicatorPorts>> = {
  ...SAWASAWA_SOURCES,
  'repropulse.approved_cases': async ({ filters, ports }) => {
    const rows = await ports.repropulse.approvedCases({
      from: filters.from,
      to: filters.to,
      countryId: filters.countryId,
    });
    return countRows(
      rows,
      filters,
      (r) => r.created_at,
      filters.disaggregateBy === 'country'
        ? (r) => ({ key: r.country_id ?? 'unknown', label: r.country_name ?? 'Unknown' })
        : undefined
    );
  },
};
