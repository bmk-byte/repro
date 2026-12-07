import { describe, it, expect, vi } from 'vitest';
import { pickTarget, pickBaseline } from './api';

vi.mock('../../lib/supabase', () => ({ supabase: {} }));

const filters = { from: '2026-01-01', to: '2026-03-31', countryId: 'ug', organisationId: 'org-a' };

describe('pickTarget', () => {
  const targets = [
    { organisation_id: null, country_id: null, period_start: '2026-01-01', period_end: '2026-12-31', target_value: 100 },
    { organisation_id: null, country_id: 'ug', period_start: '2026-01-01', period_end: '2026-12-31', target_value: 60 },
    { organisation_id: 'org-a', country_id: 'ug', period_start: '2026-01-01', period_end: '2026-12-31', target_value: 20 },
    { organisation_id: 'org-b', country_id: 'ug', period_start: '2026-01-01', period_end: '2026-12-31', target_value: 5 },
    { organisation_id: 'org-a', country_id: 'ug', period_start: '2025-01-01', period_end: '2025-12-31', target_value: 1 },
  ];

  it('prefers the most specific target for an overlapping period', () => {
    expect(pickTarget(targets, filters)?.target_value).toBe(20);
    expect(pickTarget(targets, { ...filters, organisationId: undefined })?.target_value).toBe(60);
    expect(pickTarget(targets, { from: '2026-01-01', to: '2026-03-31' })?.target_value).toBe(100);
  });

  it('returns null when nothing applies', () => {
    expect(pickTarget(targets, { from: '2030-01-01', to: '2030-02-01' })).toBeNull();
  });
});

describe('pickBaseline', () => {
  it('ignores baselines for other organisations', () => {
    const b = [{ organisation_id: 'org-b', country_id: null, baseline_value: 3, baseline_date: '2025-12-31' }];
    expect(pickBaseline(b, filters)).toBeNull();
  });
});
