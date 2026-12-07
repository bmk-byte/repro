// @vitest-environment node
import { describe, it, expect, beforeAll } from 'vitest';
import { createTestDb, seedUser, CORE_MIGRATIONS, type TestDb } from './harness';

const id = (n: number) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const USERS = {
  member: { id: id(1), email: 'member@example.org' },
  afyaModerator: { id: id(2), email: 'mod@afyanahaki.org', isModerator: true },
  cehurdModerator: { id: id(3), email: 'lead@cehurd.org', isModerator: true, organization: 'CEHURD' },
  unmatchedModerator: { id: id(4), email: 'x@unknown-ngo.org', isModerator: true, organization: 'Some NGO Nobody Listed' },
  admin: { id: id(5), email: 'admin@afyanahaki.org', isAdmin: true },
};
const FULL = ['moderator', 'partner_moderator', 'admin'];

describe('core indicators', () => {
  let t: TestDb;
  let demoId: string;

  beforeAll(async () => {
    t = await createTestDb(CORE_MIGRATIONS);
    for (const u of Object.values(USERS)) await seedUser(t, u);
    [{ id: demoId }] = await t.asOwner<{ id: string }>(`SELECT id FROM core_indicators WHERE code = 'REPRO-DEMO-1'`);
  });

  it('lets module members read definitions, and nobody signed out', async () => {
    expect(await t.asUser(USERS.member.id, `SELECT code FROM core_indicators`)).toEqual([{ code: 'REPRO-DEMO-1' }]);
    await expect(t.asAnon(`SELECT 1 FROM core_indicators`)).rejects.toThrow(/permission denied/);
  });

  it('lets only admins set targets and baselines, and audits them', async () => {
    await expect(
      t.asUser(USERS.afyaModerator.id, `INSERT INTO core_indicator_targets (indicator_id, period_start, period_end, target_value) VALUES ($1, '2026-01-01', '2026-12-31', 100)`, [demoId])
    ).rejects.toThrow(/row-level security/);
    await t.asUser(USERS.admin.id, `INSERT INTO core_indicator_targets (indicator_id, period_start, period_end, target_value) VALUES ($1, '2026-01-01', '2026-12-31', 100)`, [demoId]);
    await t.asUser(USERS.admin.id, `INSERT INTO core_indicator_baselines (indicator_id, baseline_value, baseline_date) VALUES ($1, 40, '2025-12-31')`, [demoId]);
    expect(await t.asUser(USERS.member.id, `SELECT target_value::int AS v FROM core_indicator_targets`)).toEqual([{ v: 100 }]);
    const audit = await t.asOwner<{ entity_type: string }>(`SELECT entity_type FROM core_audit_log WHERE entity_type LIKE 'core_indicator_%' ORDER BY entity_type`);
    expect(audit.map((a) => a.entity_type)).toEqual(['core_indicator_baselines', 'core_indicator_targets']);
  });

  it('works out each caller’s reach, never treating an unmatched partner as everyone', async () => {
    const scope = async (userId: string) =>
      (await t.asUser<{ s: { all: boolean; organisation_ids: string[] } }>(userId, `SELECT core_module_scope('repropulse', $1::text[]) AS s`, [FULL]))[0].s;
    const [{ id: cehurd }] = await t.asOwner<{ id: string }>(`SELECT core_find_organisation('CEHURD') AS id`);

    expect(await scope(USERS.afyaModerator.id)).toEqual({ all: true, organisation_ids: [] });
    expect(await scope(USERS.admin.id)).toEqual({ all: true, organisation_ids: [] });
    expect(await scope(USERS.cehurdModerator.id)).toEqual({ all: false, organisation_ids: [cehurd] });
    expect(await scope(USERS.unmatchedModerator.id)).toEqual({ all: false, organisation_ids: [] });
    expect(await scope(USERS.member.id)).toEqual({ all: false, organisation_ids: [] });
  });
});
