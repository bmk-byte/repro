// @vitest-environment node
import { describe, it, expect, beforeAll } from 'vitest';
import { createSscWorld, createCase, USERS, daysAgo, isoDate, type SscWorld } from './fixtures';

describe('Sawa Sawa coordination, files, retention and activity log', () => {
  let w: SscWorld;
  beforeAll(async () => {
    w = await createSscWorld();
  });

  describe('implementation plans', () => {
    it('supervisor drafts and submits; coordinator returns with a reason, then approves; every step is logged', async () => {
      const [{ id: plan }] = await w.t.asUser<{ id: string }>(USERS.supervisorA.id,
        `INSERT INTO ssc_implementation_plans (organisation_id, title, period_start, period_end)
         VALUES ($1, 'Q1 plan', '2026-08-01', '2026-10-31') RETURNING id`, [w.orgA]);
      await expect(
        w.t.asUser(USERS.supervisorB.id, `INSERT INTO ssc_implementation_plans (organisation_id, title, period_start, period_end) VALUES ($1, 'x plan', '2026-08-01', '2026-10-31')`, [w.orgA])
      ).rejects.toThrow(/row-level security/);
      // Supervisors cannot approve their own plan.
      await expect(
        w.t.asUser(USERS.supervisorA.id, `UPDATE ssc_implementation_plans SET status = 'approved' WHERE id = $1`, [plan])
      ).rejects.toThrow(/row-level security/);

      await expect(w.t.asUser(USERS.coordinator.id, `SELECT ssc_review_plan($1, true)`, [plan])).rejects.toThrow(/not awaiting review/);
      await w.t.asUser(USERS.supervisorA.id, `UPDATE ssc_implementation_plans SET status = 'submitted' WHERE id = $1`, [plan]);
      await expect(w.t.asUser(USERS.supervisorA.id, `SELECT ssc_review_plan($1, true)`, [plan])).rejects.toThrow(/Only coordinators/);
      await expect(w.t.asUser(USERS.coordinator.id, `SELECT ssc_review_plan($1, false, '')`, [plan])).rejects.toThrow(/Say why/);
      await w.t.asUser(USERS.coordinator.id, `SELECT ssc_review_plan($1, false, 'Add district targets')`, [plan]);
      await w.t.asUser(USERS.supervisorA.id, `UPDATE ssc_implementation_plans SET status = 'submitted' WHERE id = $1`, [plan]);
      await w.t.asUser(USERS.coordinator.id, `SELECT ssc_review_plan($1, true, 'Thanks')`, [plan]);
      // An approved plan is closed to edits.
      expect(await w.t.asUser(USERS.supervisorA.id, `UPDATE ssc_implementation_plans SET title = 'changed' WHERE id = $1 RETURNING id`, [plan])).toEqual([]);

      const events = await w.t.asUser<{ to_status: string; comment: string | null }>(USERS.supervisorA.id,
        `SELECT to_status, comment FROM ssc_plan_events WHERE plan_id = $1 ORDER BY at, to_status`, [plan]);
      expect(events.map((e) => e.to_status)).toEqual(['draft', 'submitted', 'returned', 'submitted', 'approved']);
      expect(events.find((e) => e.to_status === 'returned')?.comment).toBe('Add district targets');
      expect(await w.t.asUser(USERS.supervisorB.id, `SELECT 1 FROM ssc_implementation_plans`)).toEqual([]);
      expect(await w.t.asUser(USERS.sscA.id, `SELECT 1 FROM ssc_implementation_plans`)).toEqual([]);
    });
  });

  describe('file access', () => {
    const access = (userId: string, type: string, id: string) =>
      w.t.asUser<{ ok: boolean }>(userId, `SELECT core_file_access('sawasawa', NULL, $1, $2) AS ok`, [type, id]).then((r) => r[0].ok);

    it('case documents follow the survivor rule: handling SSC and supervisor only', async () => {
      const { id } = await createCase(w, { organisationId: w.orgA, championId: w.champions.sscA });
      expect(await access(USERS.sscA.id, 'case', id)).toBe(true);
      expect(await access(USERS.supervisorA.id, 'case', id)).toBe(true);
      for (const u of [USERS.coordinator, USERS.sscA2, USERS.sscB, USERS.meOfficer, USERS.viewer, USERS.outsider]) {
        expect(await access(u.id, 'case', id)).toBe(false);
      }
    });

    it('meeting minutes: field staff of the organisation and programme staff', async () => {
      const [{ id }] = await w.t.asUser<{ id: string }>(USERS.sscA.id,
        `INSERT INTO ssc_meetings (organisation_id, meeting_date, actor_types) VALUES ($1, $2, ARRAY['health_workers']) RETURNING id`,
        [w.orgA, isoDate(new Date())]);
      for (const u of [USERS.sscA, USERS.supervisorA, USERS.coordinator, USERS.programmeOfficer]) {
        expect(await access(u.id, 'meeting', id)).toBe(true);
      }
      for (const u of [USERS.sscB, USERS.supervisorB, USERS.viewer, USERS.meOfficer]) {
        expect(await access(u.id, 'meeting', id)).toBe(false);
      }
    });

    it('unknown entity types and malformed ids are refused', async () => {
      expect(await access(USERS.coordinator.id, 'survivor', '00000000-0000-0000-0000-000000000001')).toBe(false);
      expect(await access(USERS.coordinator.id, 'meeting', "x' OR 1=1")).toBe(false);
    });
  });

  describe('retention', () => {
    it('marks champions active only with activity inside the window', async () => {
      // sscA logged a case recently; sscB's last session was 120 days ago; sscA2 has never logged anything.
      await createCase(w, { organisationId: w.orgA, championId: w.champions.sscA });
      await w.t.asOwner(
        `INSERT INTO ssc_sessions (organisation_id, session_date, created_by_champion_id, created_at) VALUES ($1, $2, $3, $4)`,
        [w.orgB, isoDate(daysAgo(120)), w.champions.sscB, daysAgo(120).toISOString()]);
      await expect(w.t.asUser(USERS.coordinator.id, `SELECT * FROM ssc_recalculate_retention()`)).rejects.toThrow(/permission denied/);
      await w.t.asService(`SELECT * FROM ssc_recalculate_retention()`);
      const rows = await w.t.asOwner<{ id: string; active: boolean }>(`SELECT id, active FROM ssc_champions`);
      const active = Object.fromEntries(rows.map((r) => [r.id, r.active]));
      expect(active[w.champions.sscA]).toBe(true);
      expect(active[w.champions.sscB]).toBe(false);
      expect(active[w.champions.sscA2]).toBe(false);

      // A longer window brings sscB back.
      await w.t.asOwner(`UPDATE core_settings SET value = '180'::jsonb WHERE key = 'sawasawa.retention_window_days'`);
      await w.t.asService(`SELECT * FROM ssc_recalculate_retention()`);
      const [{ active: b }] = await w.t.asOwner<{ active: boolean }>(`SELECT active FROM ssc_champions WHERE id = $1`, [w.champions.sscB]);
      expect(b).toBe(true);
      await w.t.asOwner(`UPDATE core_settings SET value = '90'::jsonb WHERE key = 'sawasawa.retention_window_days'`);
    });
  });

  describe('activity log', () => {
    it('M&E officers and coordinators see who did what, without values or survivor reads', async () => {
      const { id } = await createCase(w, { organisationId: w.orgA, championId: w.champions.sscA });
      await w.t.asUser(USERS.sscA.id, `SELECT ssc_authorise_survivor_read($1)`, [id]);
      const log = await w.t.asUser<Record<string, unknown>>(USERS.meOfficer.id,
        `SELECT * FROM ssc_activity_log(now() - interval '1 day', now() + interval '1 minute', 1000)`);
      expect(log.length).toBeGreaterThan(0);
      expect(Object.keys(log[0]).sort()).toEqual(['action', 'actor_user_id', 'at', 'entity_type', 'organisation_id']);
      expect(log.some((l) => l.entity_type === 'ssc_survivor')).toBe(false);
      for (const u of [USERS.viewer, USERS.supervisorA, USERS.sscA, USERS.outsider]) {
        await expect(w.t.asUser(u.id, `SELECT * FROM ssc_activity_log(now() - interval '1 day', now())`)).rejects.toThrow(/Only M&E officers/);
      }
    });

    it('the case audit trail never carries survivor identity', async () => {
      const leaks = await w.t.asOwner(
        `SELECT 1 FROM core_audit_log WHERE module = 'sawasawa' AND changed_fields::text ~* '(name_enc|contact_enc|v1:)'`);
      expect(leaks).toEqual([]);
    });
  });
});
