// @vitest-environment node
import { describe, it, expect, vi } from 'vitest';

// The export helpers import the Supabase client; these tests only use pure functions.
vi.mock('../lib/supabase', () => ({ supabase: {} }));

import {
  rapidResponseClock, nextStatuses, needsBackdateReason, isFuture, monthRange, quarterRange,
  programmeYearRange, validateChampionRows, cycleDays, meetsCertificationRule,
} from '../sawasawa/data/logic';
import { sscAccess } from '../sawasawa/access';
import { packCodes, buildPackRows, SSC_INDICATORS } from '../sawasawa/exports';
import { hasModuleRole, type ModuleRoleGrant } from '../core/access/moduleRoles';
import type { IndicatorResponse } from '../core/indicators/api';

const NOW = new Date('2026-12-08T12:00:00Z');
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3_600_000).toISOString();
const openCase = (h: number) => ({
  identified_at: hoursAgo(h), first_response_at: null, first_response_type: null, rr_breached_at: null, status: 'documented' as const,
});

describe('48-hour clock (UI mirror)', () => {
  it('moves through the stages', () => {
    expect(rapidResponseClock(openCase(2), NOW)).toMatchObject({ stage: 'ok', hoursLeft: 46, breached: false });
    expect(rapidResponseClock(openCase(25), NOW).stage).toBe('24h');
    expect(rapidResponseClock(openCase(37), NOW).stage).toBe('36h');
    expect(rapidResponseClock(openCase(49), NOW)).toMatchObject({ stage: 'breached', breached: true });
  });

  it('stops only on a counted response type', () => {
    const responded = { ...openCase(30), first_response_at: hoursAgo(1), first_response_type: 'referral' };
    expect(rapidResponseClock(responded, NOW).stage).toBe('done');
    expect(rapidResponseClock(responded, NOW, ['legal_advice']).stage).toBe('24h');
  });

  it('keeps a recorded breach after the response', () => {
    const late = { ...openCase(60), first_response_at: hoursAgo(1), first_response_type: 'referral', rr_breached_at: hoursAgo(12) };
    expect(rapidResponseClock(late, NOW)).toMatchObject({ stopped: true, breached: true, stage: 'breached' });
  });
});

describe('case status flow (UI mirror)', () => {
  it('never moves backwards or out of a closed case', () => {
    expect(nextStatuses({ status: 'closed', first_response_at: null })).toEqual([]);
    expect(nextStatuses({ status: 'responded', first_response_at: hoursAgo(1) })).not.toContain('documented');
  });

  it('needs a first response before referral or follow-up', () => {
    expect(nextStatuses({ status: 'identified', first_response_at: null })).toEqual(['documented', 'responded', 'closed', 'filed']);
    expect(nextStatuses({ status: 'documented', first_response_at: null })).not.toContain('referred');
    expect(nextStatuses({ status: 'documented', first_response_at: hoursAgo(1) })).toContain('referred');
  });
});

describe('dates', () => {
  it('backdating and future checks', () => {
    expect(needsBackdateReason(new Date(hoursAgo(23)), NOW)).toBe(false);
    expect(needsBackdateReason(new Date(hoursAgo(25)), NOW)).toBe(true);
    expect(needsBackdateReason(new Date(hoursAgo(25)), NOW, 48)).toBe(false);
    expect(isFuture(new Date(NOW.getTime() + 60_000), NOW)).toBe(false);
    expect(isFuture(new Date(NOW.getTime() + 3_600_000), NOW)).toBe(true);
  });

  it('reporting periods', () => {
    expect(monthRange(new Date(2027, 1, 10))).toEqual({ from: '2027-02-01', to: '2027-02-28' });
    expect(quarterRange(new Date(2026, 10, 3))).toEqual({ from: '2026-10-01', to: '2026-12-31' });
    expect(programmeYearRange(new Date(2026, 7, 1))).toEqual({ from: '2026-08-01', to: '2027-07-31' });
    expect(programmeYearRange(new Date(2027, 6, 31))).toEqual({ from: '2026-08-01', to: '2027-07-31' });
  });

  it('training days and the certification rule', () => {
    expect(cycleDays('2026-12-30', '2027-01-02')).toEqual(['2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02']);
    expect(meetsCertificationRule(5, 5, 70, 70)).toBe(true);
    expect(meetsCertificationRule(4, 5, 90, 70)).toBe(false);
    expect(meetsCertificationRule(5, 5, null, 70)).toBe(false);
  });
});

describe('champion CSV import', () => {
  it('reports each bad row with its spreadsheet row number', () => {
    const { valid, issues } = validateChampionRows([
      { full_name: 'Grace A', email: 'Grace@Example.org', sex: 'F', organisation: 'CEHURD' },
      { full_name: 'X', email: '', sex: 'f', organisation: 'CEHURD' },
      { full_name: 'John B', email: 'not-an-email', sex: 'm', organisation: 'CEHURD' },
      { full_name: 'Grace C', email: 'grace@example.org', sex: 'f', organisation: 'CEHURD' },
      { full_name: 'Sam D', email: '', sex: 'unknown', organisation: 'CEHURD' },
      { full_name: 'Ann E', email: '', sex: '', organisation: '' },
    ]);
    expect(valid).toHaveLength(1);
    expect(valid[0]).toMatchObject({ email: 'grace@example.org', sex: 'female', district: null });
    expect(issues).toEqual([
      { row: 3, message: 'full_name' }, { row: 4, message: 'email' }, { row: 5, message: 'duplicate_email' },
      { row: 6, message: 'sex' }, { row: 7, message: 'organisation' },
    ]);
  });
});

const ORG_A = 'org-a';
const ORG_B = 'org-b';
const g = (role: string, organisation_id: string | null = null, module = 'sawasawa'): ModuleRoleGrant =>
  ({ module, role, organisation_id }) as ModuleRoleGrant;

describe('Sawa Sawa screen access', () => {
  it('SSC: field work in their organisation, no settings or plans', () => {
    const a = sscAccess([g('ssc', ORG_A)]);
    expect(a.fieldOrgs).toEqual([ORG_A]);
    expect(a).toMatchObject({ canRecordField: true, canSeeCases: true, canSeePlans: false, canManageSettings: false, canReviewRegistrations: false });
  });

  it('partner supervisor: reviews registrations and plans for their organisation', () => {
    const a = sscAccess([g('partner_supervisor', ORG_B)]);
    expect(a).toMatchObject({ supervisedOrgs: [ORG_B], canReviewRegistrations: true, canSeePlans: true, canRecordField: true });
  });

  it('aggregate-only roles see no case screens', () => {
    for (const role of ['viewer', 'me_officer', 'programme_officer']) {
      const a = sscAccess([g(role)]);
      expect(a.canSeeCases, role).toBe(false);
      expect(a.canRecordField, role).toBe(false);
      expect(a.canSeeIndicators, role).toBe(true);
    }
    expect(sscAccess([g('me_officer')]).canSeeActivityLog).toBe(true);
    expect(sscAccess([g('viewer')]).canSeeActivityLog).toBe(false);
  });

  it('coordinator manages settings and training', () => {
    expect(sscAccess([g('coordinator')])).toMatchObject({ canManageSettings: true, canManageTraining: true, canSeeCases: true, canRecordField: false });
  });

  it('grants from other modules give nothing', () => {
    const a = sscAccess([g('admin', null, 'repropulse'), g('editor', null, 'scorecard')]);
    expect(a.isMember).toBe(false);
    expect(a.canSeeIndicators).toBe(false);
  });

  it('an SSC or supervisor grant without an organisation counts for nothing', () => {
    expect(hasModuleRole([g('ssc')], 'sawasawa')).toBe(false);
    expect(hasModuleRole([g('partner_supervisor')], 'sawasawa')).toBe(false);
    expect(hasModuleRole([g('ssc', ORG_A)], 'sawasawa', ['ssc'], ORG_B)).toBe(false);
    expect(hasModuleRole([g('coordinator')], 'sawasawa', ['coordinator'], ORG_B)).toBe(true);
  });
});

describe('report packs', () => {
  it('a quarterly pack adds the quarterly indicators; an annual pack has all 16', () => {
    const monthly = packCodes('monthly');
    expect(monthly).toEqual(['SSC-O2-1', 'SSC-O2-2', 'SSC-O2-3', 'SSC-O3-1', 'SSC-O3-2']);
    expect(packCodes('quarterly')).toEqual(expect.arrayContaining([...monthly, 'SSC-O2-4', 'SSC-O3-3']));
    expect(packCodes('quarterly')).toHaveLength(7);
    expect(packCodes('annual')).toHaveLength(SSC_INDICATORS.length);
    expect(SSC_INDICATORS).toHaveLength(16);
  });

  it('builds the summary rows, hiding suppressed values and choosing the most specific target', () => {
    const filters = { from: '2026-10-01', to: '2026-12-31', organisationId: ORG_A };
    const base = { filters, series: [], breakdown: [], generatedAt: NOW.toISOString(), unit: 'cases' };
    const results: IndicatorResponse[] = [
      {
        ...base, code: 'SSC-O2-1', name: 'Cases documented', value: 12, suppressed: false,
        targets: [
          { organisation_id: null, country_id: null, period_start: '2026-08-01', period_end: '2027-07-31', target_value: 100 },
          { organisation_id: ORG_A, country_id: null, period_start: '2026-08-01', period_end: '2027-07-31', target_value: 40 },
          { organisation_id: ORG_B, country_id: null, period_start: '2026-08-01', period_end: '2027-07-31', target_value: 60 },
        ],
        baselines: [{ organisation_id: null, country_id: null, baseline_value: 3, baseline_date: '2026-07-31' }],
      },
      { ...base, code: 'SSC-O3-2', name: 'People reached', value: null, suppressed: true, unit: null, targets: [], baselines: [] },
    ];
    expect(buildPackRows(results, filters, { hidden: 'hidden' })).toEqual([
      { code: 'SSC-O2-1', name: 'Cases documented', value: 12, unit: 'cases', target: 40, baseline: 3 },
      { code: 'SSC-O3-2', name: 'People reached', value: 'hidden', unit: '', target: '—', baseline: '—' },
    ]);
  });
});
