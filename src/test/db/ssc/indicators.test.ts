// @vitest-environment node
import { describe, it, expect, beforeAll } from 'vitest';
import { createSscWorld, createCase, seedSurvivor, USERS, daysAgo, hoursAgo, isoDate, type SscWorld } from './fixtures';
import { computeIndicator, type IndicatorDefinition, type Scope, type IndicatorResult } from '../../../../supabase/functions/_shared/indicators/engine.ts';
import { REGISTRY, type IndicatorPorts } from '../../../../supabase/functions/_shared/indicators/registry.ts';
import { resolveSawasawaScope, type SscRow } from '../../../../supabase/functions/_shared/indicators/sawasawa.ts';

/**
 * One test per Sawa Sawa indicator (brief §2.7), end to end: rows come from
 * the real migrations through ssc_indicator_rows (as the service role, as the
 * Edge Function calls it), and are aggregated by the real source functions.
 * Every expected number below is worked out by hand from the seed.
 */

const ALL: Scope = { organisationIds: 'all', aggregateOnly: false };
const FROM = isoDate(daysAgo(60));
const TO = isoDate(new Date());

describe('Sawa Sawa indicators', () => {
  let w: SscWorld;
  let defs: Record<string, IndicatorDefinition>;
  let district1: string, district2: string, country: string;
  let championC: string;
  let entity1: string, entity2: string, entity3: string;
  const sourcesCalled: { source: string; organisationIds: string[] | null }[] = [];

  const ports = (): IndicatorPorts => ({
    repropulse: { approvedCases: async () => [] },
    sawasawa: {
      rows: async (source, { from, to, organisationIds }) => {
        sourcesCalled.push({ source, organisationIds });
        const [{ r }] = await w.t.asService<{ r: SscRow[] }>(
          `SELECT ssc_indicator_rows($1, $2::date, $3::date, $4::uuid[]) AS r`, [source, from, to, organisationIds]);
        return r;
      },
    },
  });

  const run = (code: string, filters: Record<string, string> = {}, scope: Scope = ALL): Promise<IndicatorResult> =>
    computeIndicator(defs[code], { from: FROM, to: TO, ...filters }, scope, REGISTRY, ports());

  const breakdown = (r: IndicatorResult) => Object.fromEntries(r.breakdown.map((c) => [c.label, c.value]));

  beforeAll(async () => {
    w = await createSscWorld();
    const { t } = w;
    const rows = await t.asOwner<IndicatorDefinition>(
      `SELECT code, module, name, type, frequency, unit, source_key, allowed_disaggregations FROM core_indicators WHERE module = 'sawasawa'`);
    defs = Object.fromEntries(rows.map((d) => [d.code, d]));

    [{ id: country }] = await t.asOwner<{ id: string }>(`INSERT INTO countries (name, code) VALUES ('Uganda', 'UG') RETURNING id`);
    [{ id: district1 }] = await t.asOwner<{ id: string }>(`INSERT INTO core_districts (country_id, name) VALUES ($1, 'Gulu') RETURNING id`, [country]);
    [{ id: district2 }] = await t.asOwner<{ id: string }>(`INSERT INTO core_districts (country_id, name) VALUES ($1, 'Lira') RETURNING id`, [country]);
    await t.asOwner(`UPDATE ssc_champions SET country_id = $1`, [country]);

    // --- Training: sscA (F) and sscA2 (M) pass the initial cycle; C (F, org B) fails and is certified by override.
    [{ id: championC }] = await t.asOwner<{ id: string }>(
      `INSERT INTO ssc_champions (full_name, organisation_id, sex, country_id) VALUES ('Champion C', $1, 'female', $2) RETURNING id`, [w.orgB, country]);
    const cycle = async (type: string) =>
      (await t.asUser<{ id: string }>(USERS.coordinator.id,
        `INSERT INTO ssc_training_cycles (title, type, start_date, end_date) VALUES ($1, $1, '2026-09-01', '2026-09-02') RETURNING id`, [type]))[0].id;
    const enrol = async (cycleId: string, champion: string, days: number, score: number) => {
      const [{ id }] = await t.asUser<{ id: string }>(USERS.coordinator.id,
        `INSERT INTO ssc_training_participants (cycle_id, champion_id) VALUES ($1, $2) RETURNING id`, [cycleId, champion]);
      for (const day of ['2026-09-01', '2026-09-02'].slice(0, days)) {
        await t.asUser(USERS.coordinator.id, `INSERT INTO ssc_training_attendance (participant_id, day) VALUES ($1, $2)`, [id, day]);
      }
      await t.asUser(USERS.coordinator.id, `INSERT INTO ssc_assessments (participant_id, score) VALUES ($1, $2)`, [id, score]);
      return id;
    };
    const initial = await cycle('initial');
    await enrol(initial, w.champions.sscA, 2, 80);
    await enrol(initial, w.champions.sscA2, 2, 70);
    const pC = await enrol(initial, championC, 1, 30);
    await enrol(initial, w.champions.sscB, 2, 20);
    await t.asUser(USERS.coordinator.id, `SELECT ssc_evaluate_certification($1)`, [initial]);
    const [{ id: certC }] = await t.asOwner<{ id: string }>(`SELECT id FROM ssc_certifications WHERE participant_id = $1`, [pC]);
    await t.asUser(USERS.coordinator.id, `SELECT ssc_override_certification($1, 'certified', 'Assessed again on site')`, [certC]);
    const leadership = await cycle('advanced_leadership');
    await enrol(leadership, w.champions.sscA, 2, 90);
    await enrol(leadership, w.champions.sscB, 1, 90);
    await t.asUser(USERS.coordinator.id, `SELECT ssc_evaluate_certification($1)`, [leadership]);

    // --- Cases.
    const advance = async (id: string, responseAfterHours: number | null, type = 'legal_advice') => {
      await t.asOwner(`UPDATE ssc_cases SET status = 'documented' WHERE id = $1`, [id]);
      if (responseAfterHours !== null) {
        await t.asOwner(
          `UPDATE ssc_cases SET status = 'responded', first_response_at = identified_at + make_interval(hours => $2), first_response_type = $3 WHERE id = $1`,
          [id, responseAfterHours, type]);
      }
    };
    const survivor1 = await seedSurvivor(t, w.orgA);
    // c1: org A, Gulu, answered in 5h, health service after 3 days, followed up, closed: complete.
    const c1 = (await createCase(w, { organisationId: w.orgA, championId: w.champions.sscA, identifiedAt: daysAgo(10), survivorPseudonym: survivor1 })).id;
    await t.asOwner(`UPDATE ssc_cases SET district_id = $2 WHERE id = $1`, [c1, district1]);
    await advance(c1, 5);
    const [{ id: ref1 }] = await t.asOwner<{ id: string }>(
      `INSERT INTO ssc_referrals (case_id, service_type, referral_date) VALUES ($1, 'health', $2) RETURNING id`, [c1, isoDate(daysAgo(10))]);
    await t.asOwner(`UPDATE ssc_referrals SET feedback_status = 'received_service', service_received_on = $2 WHERE id = $1`, [ref1, isoDate(daysAgo(7))]);
    await t.asOwner(`INSERT INTO ssc_case_events (case_id, event_type) VALUES ($1, 'follow_up')`, [c1]);
    await t.asOwner(`UPDATE ssc_cases SET status = 'closed' WHERE id = $1`, [c1]);
    // c2: org A, Lira, answered after 60h, legal referral pending.
    const c2 = (await createCase(w, { organisationId: w.orgA, championId: w.champions.sscA, identifiedAt: daysAgo(9) })).id;
    await t.asOwner(`UPDATE ssc_cases SET district_id = $2 WHERE id = $1`, [c2, district2]);
    await advance(c2, 60);
    await t.asOwner(`INSERT INTO ssc_referrals (case_id, service_type, referral_date) VALUES ($1, 'legal', $2)`, [c2, isoDate(daysAgo(6))]);
    // c3: org A, not yet documented.
    await createCase(w, { organisationId: w.orgA, championId: w.champions.sscA2, identifiedAt: hoursAgo(30) });
    // c4: org B, answered in 10h by intervention.
    const c4 = (await createCase(w, { organisationId: w.orgB, championId: w.champions.sscB, identifiedAt: daysAgo(7) })).id;
    await advance(c4, 10, 'intervention');
    // c5: the same survivor as c1, answered in 2h (counts once in SSC-O2-2).
    const c5 = (await createCase(w, { organisationId: w.orgA, championId: w.champions.sscA, identifiedAt: daysAgo(3), survivorPseudonym: survivor1 })).id;
    await advance(c5, 2, 'referral');
    // Outside the period: ignored by every case indicator.
    const old = (await createCase(w, { organisationId: w.orgA, championId: w.champions.sscA, identifiedAt: daysAgo(90) })).id;
    await advance(old, 1);

    // --- Sustainability.
    const entity = async (org: string, name: string, status: string) =>
      (await t.asOwner<{ id: string }>(`INSERT INTO ssc_entities (organisation_id, name, status, status_since) VALUES ($1, $2, $3, $4) RETURNING id`,
        [org, name, status, isoDate(daysAgo(30))]))[0].id;
    entity1 = await entity(w.orgA, 'Gulu Champions Network', 'registered');
    entity2 = await entity(w.orgA, 'Lira Youth Group', 'informal');
    entity3 = await entity(w.orgB, 'CEHURD Champions', 'under_mou');

    // --- Engagement. s1: org A, Gulu, headcount 12 F 20–24 + 8 M 25–49, run independently by entity 1.
    const [{ id: s1 }] = await t.asOwner<{ id: string }>(
      `INSERT INTO ssc_sessions (organisation_id, session_date, district_id, attendance_mode, entity_id, independent_activity, created_by_champion_id)
       VALUES ($1, $2, $3, 'headcount', $4, true, $5) RETURNING id`, [w.orgA, isoDate(daysAgo(5)), district1, entity1, w.champions.sscA]);
    await t.asOwner(`INSERT INTO ssc_session_headcounts (session_id, sex, age_band, count) VALUES ($1, 'female', '20_24', 12), ($1, 'male', '25_49', 8), ($1, 'intersex', 'under_15', 0)`, [s1]);
    // s2: org B, Lira, two named attendees (F 15–19).
    const [{ id: s2 }] = await t.asOwner<{ id: string }>(
      `INSERT INTO ssc_sessions (organisation_id, session_date, district_id, attendance_mode, created_by_champion_id)
       VALUES ($1, $2, $3, 'named', $4) RETURNING id`, [w.orgB, isoDate(daysAgo(4)), district2, w.champions.sscB]);
    await t.asOwner(`INSERT INTO ssc_session_attendees (session_id, full_name, sex, age_band) VALUES ($1, 'P One', 'female', '15_19'), ($1, 'P Two', 'female', '15_19')`, [s2]);

    // Meetings: m1 has action points; m2 has minutes attached; m3 has neither.
    await t.asOwner(`INSERT INTO ssc_meetings (organisation_id, meeting_date, actor_types, action_points) VALUES ($1, $2, ARRAY['health_workers','local_government'], 'Follow up with DHO')`,
      [w.orgA, isoDate(daysAgo(8))]);
    const [{ id: m2 }] = await t.asOwner<{ id: string }>(
      `INSERT INTO ssc_meetings (organisation_id, meeting_date, actor_types) VALUES ($1, $2, ARRAY['justice_actors']) RETURNING id`, [w.orgB, isoDate(daysAgo(8))]);
    await t.asOwner(
      `INSERT INTO core_files (module, organisation_id, entity_type, entity_id, file_name, mime_type, size, storage_path, status)
       VALUES ('sawasawa', $1, 'meeting', $2, 'minutes.pdf', 'application/pdf', 100, $3, 'ready')`, [w.orgB, m2, `${w.orgB}/meeting/${m2}/a.pdf`]);
    await t.asOwner(`INSERT INTO ssc_meetings (organisation_id, meeting_date, actor_types) VALUES ($1, $2, ARRAY['health_workers'])`, [w.orgA, isoDate(daysAgo(8))]);

    // Surveys: five respondents in Gulu, three pass.
    const service = (correct: boolean) => ({ provider_id: null, name: 'x', correct });
    const surveys: [string, boolean[], boolean][] = [
      ['female', [true, true, true], true], ['female', [true, true, true, false], true], ['male', [true, true, true], true],
      ['male', [true, true, true], false], ['female', [true, true, false], true],
    ];
    for (const [sex, services, explain] of surveys) {
      await t.asOwner(
        `INSERT INTO ssc_surveys (organisation_id, survey_date, district_id, respondent_sex, respondent_age_band, services, can_explain_access)
         VALUES ($1, $2, $3, $4, '25_49', $5::jsonb, $6)`,
        [w.orgA, isoDate(daysAgo(6)), district1, sex, JSON.stringify(services.map(service)), explain]);
    }

    // Partnerships: entity 1 twice (local government, CSO), champion A once (health facility).
    for (const [holder, type] of [['e', 'local_government'], ['e', 'cso_ngo'], ['c', 'health_facility']] as const) {
      await t.asOwner(
        `INSERT INTO ssc_partnerships (organisation_id, entity_id, champion_id, counterpart, counterpart_type, partnership_type, start_date)
         VALUES ($1, $2, $3, 'Counterpart', $4, 'MOU', $5)`,
        [w.orgA, holder === 'e' ? entity1 : null, holder === 'c' ? w.champions.sscA : null, type, isoDate(daysAgo(20))]);
    }

    // Resources: UGX 500,000 cash + UGX 250,000 in kind count. USD without a UGX value and core funding do not.
    const resource = (entityId: string, org: string, type: string, amount: number, currency: string, outside = true) =>
      t.asOwner(
        `INSERT INTO ssc_resource_mobilisations (organisation_id, entity_id, received_on, type, amount, currency, source, outside_core_funding)
         VALUES ($1, $2, $3, $4, $5, $6, 'District council', $7)`, [org, entityId, isoDate(daysAgo(15)), type, amount, currency, outside]);
    await resource(entity1, w.orgA, 'cash', 500000, 'UGX');
    await resource(entity2, w.orgA, 'in_kind', 250000, 'UGX');
    await resource(entity3, w.orgB, 'in_kind', 200, 'USD');
    await resource(entity3, w.orgB, 'cash', 100000, 'UGX', false);
  });

  it('registers all sixteen indicators', () => {
    expect(Object.keys(defs).sort()).toEqual([
      'SSC-O1-1', 'SSC-O2-1', 'SSC-O2-2', 'SSC-O2-3', 'SSC-O2-4', 'SSC-O2-5', 'SSC-O3-1', 'SSC-O3-2', 'SSC-O3-3', 'SSC-O3-4',
      'SSC-O4-1', 'SSC-O4-2', 'SSC-O4-3', 'SSC-O4-4', 'SSC-O4-5', 'SSC-O4-6',
    ]);
    for (const d of Object.values(defs)) expect(REGISTRY[d.source_key], d.code).toBeTypeOf('function');
  });

  it('SSC-O1-1 trained and certified, by sex and organisation', async () => {
    const r = await run('SSC-O1-1', { disaggregateBy: 'sex' });
    expect(r.value).toBe(3);
    expect(breakdown(r)).toEqual({ Female: 2, Male: 1 });
    expect((await run('SSC-O1-1', { organisationId: w.orgB })).value).toBe(1);
  });

  it('SSC-O2-1 cases identified and documented, by organisation and district', async () => {
    expect((await run('SSC-O2-1')).value).toBe(4);
    const byOrg = await run('SSC-O2-1', { disaggregateBy: 'organisation' });
    expect(byOrg.breakdown.map((c) => [c.key, c.value])).toEqual([[w.orgA, 3], [w.orgB, 1]]);
    expect(breakdown(await run('SSC-O2-1', { disaggregateBy: 'district' }))).toEqual({ Gulu: 1, Lira: 1, Unknown: 2 });
    expect((await run('SSC-O2-1', { districtId: district1 })).value).toBe(1);
  });

  it('SSC-O2-2 survivors answered within 48h count once each', async () => {
    const r = await run('SSC-O2-2', { disaggregateBy: 'case_type' });
    expect(r.value).toBe(2);
    expect(breakdown(r)).toEqual({ 'Sexual violence': 2 });
  });

  it('SSC-O2-2 counts only the configured response types', async () => {
    await w.t.asOwner(`UPDATE core_settings SET value = '["legal_advice"]'::jsonb WHERE key = 'sawasawa.rr_stop_types'`);
    try {
      // c1 (legal advice, 5h) still counts; c4 (intervention) and c5 (referral) do not.
      expect((await run('SSC-O2-2')).value).toBe(1);
    } finally {
      await w.t.asOwner(`UPDATE core_settings SET value = '["legal_advice","referral","intervention"]'::jsonb WHERE key = 'sawasawa.rr_stop_types'`);
    }
  });

  it('SSC-O2-3 referrals by service type', async () => {
    const r = await run('SSC-O2-3', { disaggregateBy: 'service_type' });
    expect(r.value).toBe(2);
    expect(breakdown(r)).toEqual({ Health: 1, Legal: 1 });
  });

  it('SSC-O2-4 percentage of cases with complete case management', async () => {
    const r = await run('SSC-O2-4', { disaggregateBy: 'organisation' });
    expect(r.value).toBe(20); // 1 of 5 cases in the period
    expect(r.breakdown.find((c) => c.key === w.orgA)?.value).toBe(25);
    expect(r.breakdown.find((c) => c.key === w.orgB)?.value).toBe(0);
  });

  it('SSC-O2-5 average days to first legal or medical service', async () => {
    const r = await run('SSC-O2-5');
    // c1 was identified 10 days ago at the current time of day and served on
    // the date 7 days ago, which counts from midnight UTC: 3 days less the
    // time of day the test runs. (Was toBeCloseTo(3), which failed after
    // 12:00 UTC.)
    expect(r.value).toBeGreaterThan(2);
    expect(r.value).toBeLessThanOrEqual(3);
  });

  it('SSC-O3-1 dialogues, by district', async () => {
    const r = await run('SSC-O3-1', { disaggregateBy: 'district' });
    expect(r.value).toBe(2);
    expect(breakdown(r)).toEqual({ Gulu: 1, Lira: 1 });
  });

  it('SSC-O3-2 people reached from headcounts and named lists, by sex and age band', async () => {
    const bySex = await run('SSC-O3-2', { disaggregateBy: 'sex' });
    expect(bySex.value).toBe(22);
    expect(breakdown(bySex)).toEqual({ Female: 14, Male: 8 });
    expect(breakdown(await run('SSC-O3-2', { disaggregateBy: 'age_band' }))).toEqual({ '20–24': 12, '25–49': 8, '15–19': 2 });
  });

  it('SSC-O3-3 meetings with minutes or action points, by actor type', async () => {
    const r = await run('SSC-O3-3', { disaggregateBy: 'actor_type' });
    expect(r.value).toBe(2);
    expect(breakdown(r)).toEqual({ 'Health workers': 1, 'Local government': 1, 'Justice actors': 1 });
  });

  it('SSC-O3-4 percentage of respondents aware of three or more services', async () => {
    const r = await run('SSC-O3-4', { disaggregateBy: 'sex' });
    expect(r.value).toBe(60);
    expect(breakdown(r)).toEqual({ Female: 66.7, Male: 50 });
  });

  it('SSC-O4-1 entities registered or under MOU, by status', async () => {
    const r = await run('SSC-O4-1', { disaggregateBy: 'status' });
    expect(r.value).toBe(2);
    expect(breakdown(r)).toEqual({ Registered: 1, 'Under MOU': 1 });
  });

  it('SSC-O4-2 SSCs and entities with partnerships count once each', async () => {
    expect((await run('SSC-O4-2')).value).toBe(2);
    expect(breakdown(await run('SSC-O4-2', { disaggregateBy: 'counterpart_type' }))).toEqual({
      'Local government': 1, 'CSO / NGO': 1, 'Health facility': 1,
    });
  });

  it('SSC-O4-3 leadership training completed, by country', async () => {
    const r = await run('SSC-O4-3', { disaggregateBy: 'country' });
    expect(r.value).toBe(1);
    expect(breakdown(r)).toEqual({ Uganda: 1 });
  });

  it('SSC-O4-4 percentage of entities acting independently', async () => {
    expect((await run('SSC-O4-4')).value).toBe(33.3);
  });

  it('SSC-O4-5 resources beyond core funding in UGX, by type', async () => {
    const r = await run('SSC-O4-5', { disaggregateBy: 'type' });
    expect(r.value).toBe(750000);
    expect(breakdown(r)).toEqual({ Cash: 500000, 'In kind': 250000 });
  });

  it('SSC-O4-6 retention of certified champions, by organisation', async () => {
    const r = await run('SSC-O4-6', { disaggregateBy: 'organisation' });
    // A and A2 logged cases; C never logged anything.
    expect(r.value).toBe(66.7);
    expect(r.breakdown.find((c) => c.key === w.orgA)?.value).toBe(100);
    expect(r.breakdown.find((c) => c.key === w.orgB)?.value).toBe(0);
  });

  describe('scope and small numbers', () => {
    it('a supervisor only ever counts their own organisation, and cannot ask for another', async () => {
      const scope = resolveSawasawaScope([{ role: 'partner_supervisor', organisation_id: w.orgA }])!;
      sourcesCalled.length = 0;
      expect((await run('SSC-O2-1', {}, scope)).value).toBe(3);
      expect(sourcesCalled).toEqual([{ source: 'ssc.cases_documented', organisationIds: [w.orgA] }]);
      await expect(run('SSC-O2-1', { organisationId: w.orgB }, scope)).rejects.toThrow(/access to that organisation/);
    });

    it('viewers get small counts and thin percentages hidden', async () => {
      const scope = resolveSawasawaScope([{ role: 'viewer', organisation_id: null }])!;
      const sessions = await run('SSC-O3-1', {}, scope);
      expect(sessions.value).toBeNull();
      expect(sessions.suppressed).toBe(true);
      const awareness = await run('SSC-O3-4', {}, scope);
      expect(awareness.value).toBe(60); // five respondents: shown
      const timeToService = await run('SSC-O2-5', {}, scope);
      expect(timeToService.value).toBeNull(); // one case: hidden
      expect(timeToService.suppressed).toBe(true);
    });

    it('resolves scopes per brief §2.1', () => {
      expect(resolveSawasawaScope([{ role: 'me_officer', organisation_id: null }])).toEqual({ organisationIds: 'all', aggregateOnly: false });
      expect(resolveSawasawaScope([{ role: 'ssc', organisation_id: w.orgA }])).toEqual({ organisationIds: [w.orgA], aggregateOnly: true });
      expect(resolveSawasawaScope([])).toBeNull();
      expect(resolveSawasawaScope([{ role: 'ssc', organisation_id: null }])).toBeNull();
    });

    it('the rows behind every indicator carry no names, contacts or pseudonyms', async () => {
      for (const def of Object.values(defs)) {
        const [{ r }] = await w.t.asService<{ r: SscRow[] }>(`SELECT ssc_indicator_rows($1, $2::date, $3::date, NULL) AS r`, [def.source_key, FROM, TO]);
        const text = JSON.stringify(r);
        expect(text, def.code).not.toMatch(/SV-[A-Z0-9]{8}|full_name|name_enc|contact_enc|P One|Champion [A-C]/);
      }
    });

    it('nobody signed in can call the row function', async () => {
      await expect(
        w.t.asUser(USERS.coordinator.id, `SELECT ssc_indicator_rows('ssc.sessions', '2026-01-01', '2026-12-31', NULL)`)
      ).rejects.toThrow(/permission denied/);
    });
  });
});
