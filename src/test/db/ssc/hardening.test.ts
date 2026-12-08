// @vitest-environment node
import { describe, it, expect, beforeAll } from 'vitest';
import { HARDENING_MIGRATIONS, seedUser } from '../harness';
import { createSscWorld, createCase, grant, uid, USERS, type SscWorld } from './fixtures';

/** Phase 3 database changes: sync conflicts, cross-module reporting, rate-limit keys. */
describe('Phase 3 hardening (database)', () => {
  let w: SscWorld;
  beforeAll(async () => {
    w = await createSscWorld(HARDENING_MIGRATIONS);
  });

  describe('offline entries', () => {
    it('accepts a client-generated id and device time, and refuses the same id twice', async () => {
      const id = uid(9001);
      const insert = `INSERT INTO ssc_sessions (id, organisation_id, session_date, device_recorded_at)
                      VALUES ($1, $2, current_date, now() - interval '3 hours')`;
      await w.t.asUser(USERS.sscA.id, insert, [id, w.orgA]);
      // A resend after a lost response hits the primary key, which the
      // phone reads as "already sent".
      await expect(w.t.asUser(USERS.sscA.id, insert, [id, w.orgA])).rejects.toThrow(/duplicate key/);
      const [row] = await w.t.asOwner<{ device_recorded_at: string | null }>(
        `SELECT device_recorded_at FROM ssc_sessions WHERE id = $1`, [id]);
      expect(row.device_recorded_at).not.toBeNull();
    });
  });

  describe('sync conflicts', () => {
    let conflictId: string;

    it('lets field staff flag a conflict only for their own organisation', async () => {
      const [{ id }] = await w.t.asUser<{ id: string }>(USERS.sscA.id,
        `SELECT core_flag_sync_conflict('sawasawa', $1, 'ssc_training_attendance', 'p1|2026-12-01', 'overwritten',
                '{"fields": ["present"]}'::jsonb, now()) AS id`, [w.orgA]);
      conflictId = id;
      expect(conflictId).toBeTruthy();
      await expect(w.t.asUser(USERS.sscA.id,
        `SELECT core_flag_sync_conflict('sawasawa', $1, 'ssc_sessions', 'x', 'possible_duplicate')`, [w.orgB]))
        .rejects.toThrow(/not allowed/);
      await expect(w.t.asUser(USERS.outsider.id,
        `SELECT core_flag_sync_conflict('sawasawa', $1, 'ssc_sessions', 'x', 'possible_duplicate')`, [w.orgA]))
        .rejects.toThrow(/not allowed/);
    });

    it('cannot be written directly through the API', async () => {
      await expect(w.t.asUser(USERS.sscA.id,
        `INSERT INTO core_sync_conflicts (module, entity_type, entity_id, kind, user_id) VALUES ('sawasawa', 'x', 'y', 'overwritten', $1)`,
        [USERS.sscA.id])).rejects.toThrow(/permission denied/);
      await expect(w.t.asUser(USERS.supervisorA.id,
        `UPDATE core_sync_conflicts SET resolved_at = now()`)).rejects.toThrow(/permission denied/);
    });

    it('is visible to its author, the organisation supervisor and coordinators only', async () => {
      const sees = async (userId: string) =>
        (await w.t.asUser(userId, `SELECT 1 FROM core_sync_conflicts WHERE id = $1`, [conflictId])).length === 1;
      expect(await sees(USERS.sscA.id)).toBe(true);
      expect(await sees(USERS.supervisorA.id)).toBe(true);
      expect(await sees(USERS.coordinator.id)).toBe(true);
      expect(await sees(USERS.admin.id)).toBe(true);
      expect(await sees(USERS.sscA2.id)).toBe(false);
      expect(await sees(USERS.supervisorB.id)).toBe(false);
      expect(await sees(USERS.meOfficer.id)).toBe(false);
      expect(await sees(USERS.outsider.id)).toBe(false);
    });

    it('is resolved by a reviewer, not by field staff, and resolution is audited', async () => {
      await expect(w.t.asUser(USERS.sscA.id, `SELECT core_resolve_sync_conflict($1)`, [conflictId])).rejects.toThrow(/not allowed/);
      await expect(w.t.asUser(USERS.supervisorB.id, `SELECT core_resolve_sync_conflict($1)`, [conflictId])).rejects.toThrow(/not allowed/);
      await w.t.asUser(USERS.supervisorA.id, `SELECT core_resolve_sync_conflict($1)`, [conflictId]);
      const [row] = await w.t.asOwner<{ resolved_by: string }>(`SELECT resolved_by FROM core_sync_conflicts WHERE id = $1`, [conflictId]);
      expect(row.resolved_by).toBe(USERS.supervisorA.id);
      const audit = await w.t.asOwner<{ action: string }>(
        `SELECT action FROM core_audit_log WHERE entity_type = 'core_sync_conflicts' AND entity_id = $1 ORDER BY id`, [conflictId]);
      expect(audit.map((a) => a.action)).toEqual(['create', 'update']);
    });
  });

  describe('cross-module reporting', () => {
    const month = '2026-11-01';
    let uganda: string;
    let kampala: string;
    let gulu: string;

    beforeAll(async () => {
      [{ id: uganda }] = await w.t.asOwner<{ id: string }>(`INSERT INTO countries (name, code) VALUES ('Uganda', 'UG') RETURNING id`);
      [{ id: kampala }] = await w.t.asOwner<{ id: string }>(`INSERT INTO core_districts (country_id, name) VALUES ($1, 'Kampala') RETURNING id`, [uganda]);
      [{ id: gulu }] = await w.t.asOwner<{ id: string }>(`INSERT INTO core_districts (country_id, name) VALUES ($1, 'Gulu') RETURNING id`, [uganda]);

      await w.t.asOwner(`INSERT INTO cases (country_id, moderation_status, created_at) VALUES
        ($1, 'approved', '2026-11-03'), ($1, 'approved', '2026-11-20'), ($1, 'pending', '2026-11-21')`, [uganda]);
      await w.t.asOwner(`INSERT INTO scorecard_submissions (country_id, status, submitted_at) VALUES ($1, 'published', '2026-11-10')`, [uganda]);

      // 3 cases in Kampala (small: suppressed) and 5 in Gulu (shown).
      for (let i = 0; i < 8; i++) {
        const { id } = await createCase(w, { organisationId: w.orgA, championId: w.champions.sscA, identifiedAt: new Date(`2026-11-${10 + i}T09:00:00Z`) });
        await w.t.asOwner(`UPDATE ssc_cases SET district_id = $2 WHERE id = $1`, [id, i < 3 ? kampala : gulu]);
      }
      const [{ id: session }] = await w.t.asOwner<{ id: string }>(
        `INSERT INTO ssc_sessions (organisation_id, session_date, district_id) VALUES ($1, '2026-11-15', $2) RETURNING id`, [w.orgA, gulu]);
      await w.t.asOwner(`INSERT INTO ssc_session_headcounts (session_id, sex, age_band, count) VALUES
        ($1, 'female', '20_24', 12), ($1, 'male', '25_49', 7)`, [session]);
    });

    type Row = { module: string; metric: string; district_name: string | null; month: string; value: string | null; suppressed: boolean };
    const report = (userId: string, modules: string[] | null = null) =>
      w.t.asUser<Row>(userId, `SELECT module, metric, district_name, month::text, value::text, suppressed
                                FROM reporting_module_activity('2026-11-01', '2026-11-30', $1)`, [modules]);
    const find = (rows: Row[], module: string, metric: string, district: string | null = null) =>
      rows.find((r) => r.module === module && r.metric === metric && r.district_name === district && r.month === month);

    it('gives admins every module, counting only approved and published records', async () => {
      const rows = await report(USERS.admin.id);
      expect(find(rows, 'repropulse', 'cases_approved')?.value).toBe('2');
      expect(find(rows, 'scorecard', 'scorecards_published')?.value).toBe('1');
      expect(find(rows, 'sawasawa', 'cases_identified', 'Gulu')?.value).toBe('5');
      expect(find(rows, 'sawasawa', 'sessions_held', 'Gulu')?.value).toBe('1');
      expect(find(rows, 'sawasawa', 'session_participants', 'Gulu')?.value).toBe('19');
    });

    it('hides Sawa Sawa case counts of 1 to 4, for everyone', async () => {
      for (const user of [USERS.admin.id, USERS.coordinator.id]) {
        const small = find(await report(user), 'sawasawa', 'cases_identified', 'Kampala');
        expect(small).toMatchObject({ value: null, suppressed: true });
      }
    });

    it('never returns a module the caller holds no role in', async () => {
      const coordinator = await report(USERS.coordinator.id);
      expect(coordinator.some((r) => r.module === 'sawasawa')).toBe(true);
      expect(coordinator.some((r) => r.module === 'scorecard')).toBe(false);
      // Everyone is a RePropulse member, whose approved cases are public.
      expect(coordinator.some((r) => r.module === 'repropulse')).toBe(true);
    });

    it('keeps Sawa Sawa out of reach of SSCs, supervisors and organisation-limited viewers', async () => {
      const orgViewer = uid(9100);
      await seedUser(w.t, { id: orgViewer, email: 'orgviewer@example.org' });
      await grant(w.t, orgViewer, 'viewer', w.orgA);
      for (const user of [USERS.sscA.id, USERS.supervisorA.id, orgViewer, USERS.outsider.id]) {
        await expect(report(user, ['sawasawa'])).rejects.toThrow(/not allowed/);
        expect((await report(user)).some((r) => r.module === 'sawasawa')).toBe(false);
      }
      for (const user of [USERS.meOfficer.id, USERS.programmeOfficer.id, USERS.viewer.id]) {
        expect((await report(user, ['sawasawa'])).length).toBeGreaterThan(0);
      }
    });

    it('cannot be read around the function, and every call is audited', async () => {
      await expect(w.t.asUser(USERS.admin.id, `SELECT * FROM reporting_monthly_activity`)).rejects.toThrow(/permission denied/);
      await expect(w.t.asUser(USERS.coordinator.id, `SELECT * FROM reporting_sawasawa_monthly`)).rejects.toThrow(/permission denied/);
      await expect(w.t.asAnon(`SELECT * FROM reporting_module_activity('2026-11-01', '2026-11-30')`)).rejects.toThrow(/permission denied/);
      await expect(w.t.asUser(USERS.admin.id, `SELECT * FROM reporting_module_activity('2026-11-30', '2026-11-01')`)).rejects.toThrow(/five years/);

      const before = await w.t.asOwner<{ n: string }>(`SELECT count(*) AS n FROM core_audit_log WHERE entity_type = 'reporting_monthly_activity'`);
      await report(USERS.meOfficer.id);
      const after = await w.t.asOwner<{ n: string; actor: string }>(
        `SELECT count(*) OVER () AS n, actor_user_id AS actor FROM core_audit_log WHERE entity_type = 'reporting_monthly_activity' ORDER BY id DESC LIMIT 1`);
      expect(Number(after[0].n)).toBe(Number(before[0].n) + 1);
      expect(after[0].actor).toBe(USERS.meOfficer.id);
    });
  });

  describe('rate-limit keys', () => {
    const check = (userId: string, key: string) =>
      w.t.asUser<{ ok: boolean }>(userId, `SELECT check_rate_limit($1, 2, 3600) AS ok`, [key]);

    it('allows the Sawa Sawa import key for the caller only, and counts it', async () => {
      const key = `ssc-champion-import:${USERS.coordinator.id}`;
      expect((await check(USERS.coordinator.id, key))[0].ok).toBe(true);
      expect((await check(USERS.coordinator.id, key))[0].ok).toBe(true);
      expect((await check(USERS.coordinator.id, key))[0].ok).toBe(false);
      await expect(check(USERS.sscA.id, key)).rejects.toThrow(/not permitted/);
    });

    it('keeps every key the app already used, and still refuses others', async () => {
      const me = USERS.sscA.id;
      for (const key of [`send-email:${me}`, `report-export:${me}`, `bulk-case-upload:${me}`, `bulk-rapid-response-upload:${me}`, 'pwreset:someone@example.org']) {
        expect((await check(me, key))[0].ok).toBe(true);
      }
      await expect(check(me, `login:${me}`)).rejects.toThrow(/not permitted/);
      await expect(check(me, `ssc-survivor-read:${me}`)).rejects.toThrow(/not permitted/);
      const [{ ok }] = await w.t.asService<{ ok: boolean }>(`SELECT check_rate_limit($1, 5, 60) AS ok`, [`ssc-survivor-read:${me}`]);
      expect(ok).toBe(true);
    });
  });
});
