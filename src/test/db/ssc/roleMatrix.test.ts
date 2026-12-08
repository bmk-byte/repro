// @vitest-environment node
import { describe, it, expect, beforeAll } from 'vitest';
import { createSscWorld, createCase, USERS, isoDate, type SscWorld } from './fixtures';

/**
 * Brief §2.1, proved row by row. Each role is checked against what it must
 * see and, as importantly, what it must not.
 */
describe('Sawa Sawa role matrix', () => {
  let w: SscWorld;
  let caseA1: { id: string; pseudonym: string }; // handled by sscA, org A
  let caseA2: { id: string; pseudonym: string }; // handled by sscA2, org A
  let caseB: { id: string; pseudonym: string }; // handled by sscB, org B
  let sessionA: string;

  const visibleCases = async (userId: string) =>
    (await w.t.asUser<{ id: string }>(userId, `SELECT id FROM ssc_cases ORDER BY id`)).map((r) => r.id).sort();

  beforeAll(async () => {
    w = await createSscWorld();
    caseA1 = await createCase(w, { organisationId: w.orgA, championId: w.champions.sscA });
    caseA2 = await createCase(w, { organisationId: w.orgA, championId: w.champions.sscA2 });
    caseB = await createCase(w, { organisationId: w.orgB, championId: w.champions.sscB });
    [{ id: sessionA }] = await w.t.asUser<{ id: string }>(
      USERS.sscA.id,
      `INSERT INTO ssc_sessions (organisation_id, session_date) VALUES ($1, $2) RETURNING id`,
      [w.orgA, isoDate(new Date())]
    );
  });

  describe('cases', () => {
    it('an SSC sees only the cases they handle', async () => {
      expect(await visibleCases(USERS.sscA.id)).toEqual([caseA1.id]);
      expect(await visibleCases(USERS.sscB.id)).toEqual([caseB.id]);
    });

    it('a partner supervisor sees every case of their organisation, and no other', async () => {
      expect(await visibleCases(USERS.supervisorA.id)).toEqual([caseA1.id, caseA2.id].sort());
      expect(await visibleCases(USERS.supervisorB.id)).toEqual([caseB.id]);
    });

    it('a coordinator sees cases in every organisation', async () => {
      expect(await visibleCases(USERS.coordinator.id)).toEqual([caseA1.id, caseA2.id, caseB.id].sort());
    });

    it('M&E officers, programme officers, viewers and non-members see no case rows', async () => {
      for (const u of [USERS.meOfficer, USERS.programmeOfficer, USERS.viewer, USERS.outsider, USERS.admin]) {
        expect(await visibleCases(u.id)).toEqual([]);
      }
    });

    it('signed-out visitors cannot query cases at all', async () => {
      await expect(w.t.asAnon(`SELECT 1 FROM ssc_cases`)).rejects.toThrow(/permission denied/);
    });

    it('only the handling SSC or the supervisor can change a case', async () => {
      const bump = (userId: string, caseId: string) =>
        w.t.asUser<{ id: string }>(userId, `UPDATE ssc_cases SET location = 'Gulu' WHERE id = $1 RETURNING id`, [caseId]);
      expect(await bump(USERS.sscA.id, caseA1.id)).toHaveLength(1);
      expect(await bump(USERS.supervisorA.id, caseA2.id)).toHaveLength(1);
      expect(await bump(USERS.sscA2.id, caseA1.id)).toHaveLength(0);
      expect(await bump(USERS.sscB.id, caseA1.id)).toHaveLength(0);
      expect(await bump(USERS.coordinator.id, caseA1.id)).toHaveLength(0);
      expect(await bump(USERS.supervisorB.id, caseA1.id)).toHaveLength(0);
    });

    it('an SSC cannot record a case for another organisation or another champion', async () => {
      await expect(
        createCase(w, { organisationId: w.orgB, championId: w.champions.sscB, asUserId: USERS.sscA.id })
      ).rejects.toThrow(/row-level security|another organisation/);
      await expect(
        createCase(w, { organisationId: w.orgA, championId: w.champions.sscA2, asUserId: USERS.sscA.id })
      ).rejects.toThrow(/row-level security/);
    });

    it('only a supervisor can reassign a case', async () => {
      await expect(
        w.t.asUser(USERS.sscA.id, `UPDATE ssc_cases SET handling_champion_id = $1 WHERE id = $2`, [w.champions.sscA2, caseA1.id])
      ).rejects.toThrow(/row-level security|permission denied|Only a partner supervisor/);
      await w.t.asUser(USERS.supervisorA.id, `UPDATE ssc_cases SET handling_champion_id = $1 WHERE id = $2`, [w.champions.sscA2, caseA2.id]);
    });
  });

  describe('survivor identity', () => {
    const authoriseRead = (userId: string, caseId: string) =>
      w.t.asUser<{ p: string }>(userId, `SELECT ssc_authorise_survivor_read($1) AS p`, [caseId]);

    it('nobody signed in can touch the private schema directly', async () => {
      for (const u of Object.values(USERS)) {
        await expect(w.t.asUser(u.id, `SELECT * FROM ssc_private.survivors`)).rejects.toThrow(/permission denied/);
      }
      await expect(w.t.asAnon(`SELECT * FROM ssc_private.survivors`)).rejects.toThrow(/permission denied/);
    });

    it('only the handling SSC and their supervisor are authorised, and each read is audited', async () => {
      expect(await authoriseRead(USERS.sscA.id, caseA1.id)).toEqual([{ p: caseA1.pseudonym }]);
      expect(await authoriseRead(USERS.supervisorA.id, caseA1.id)).toEqual([{ p: caseA1.pseudonym }]);
      for (const u of [USERS.coordinator, USERS.sscA2, USERS.sscB, USERS.supervisorB, USERS.meOfficer,
                       USERS.programmeOfficer, USERS.viewer, USERS.outsider, USERS.admin]) {
        await expect(authoriseRead(u.id, caseA1.id)).rejects.toThrow(/cannot see|Only SSCs and supervisors|permission denied/i);
      }
      const views = await w.t.asOwner<{ actor_user_id: string }>(
        `SELECT actor_user_id FROM core_audit_log WHERE entity_type = 'ssc_survivor' AND action = 'view' ORDER BY id`
      );
      expect(views.map((v) => v.actor_user_id)).toEqual([USERS.sscA.id, USERS.supervisorA.id]);
    });

    it('the service-role loader is not callable by users', async () => {
      await expect(
        w.t.asUser(USERS.supervisorA.id, `SELECT ssc_load_survivor($1)`, [caseA1.pseudonym])
      ).rejects.toThrow(/permission denied/);
    });

    it('only field staff of the organisation can start a survivor record', async () => {
      const [{ p }] = await w.t.asUser<{ p: string }>(USERS.sscA.id, `SELECT ssc_authorise_survivor_create($1) AS p`, [w.orgA]);
      expect(p).toMatch(/^SV-[A-Z0-9]{8}$/);
      for (const u of [USERS.sscB, USERS.coordinator, USERS.meOfficer, USERS.viewer, USERS.outsider]) {
        await expect(
          w.t.asUser(u.id, `SELECT ssc_authorise_survivor_create($1)`, [w.orgA])
        ).rejects.toThrow(/cannot see|Only SSCs and supervisors|permission denied/i);
      }
    });
  });

  describe('field records', () => {
    const visibleSessions = async (userId: string) =>
      (await w.t.asUser<{ id: string }>(userId, `SELECT id FROM ssc_sessions`)).map((r) => r.id);

    it('sessions: creator, own supervisor, coordinator and programme officer read; nobody else', async () => {
      for (const u of [USERS.sscA, USERS.supervisorA, USERS.coordinator, USERS.programmeOfficer]) {
        expect(await visibleSessions(u.id)).toEqual([sessionA]);
      }
      for (const u of [USERS.sscA2, USERS.sscB, USERS.supervisorB, USERS.meOfficer, USERS.viewer, USERS.outsider]) {
        expect(await visibleSessions(u.id)).toEqual([]);
      }
    });

    it('a facilitator can edit the session; other SSCs cannot', async () => {
      const edit = (userId: string) =>
        w.t.asUser<{ id: string }>(userId, `UPDATE ssc_sessions SET notes = 'ok' WHERE id = $1 RETURNING id`, [sessionA]);
      expect(await edit(USERS.sscA2.id)).toHaveLength(0);
      await w.t.asUser(USERS.sscA.id, `INSERT INTO ssc_session_facilitators (session_id, champion_id) VALUES ($1, $2)`,
        [sessionA, w.champions.sscA2]);
      expect(await edit(USERS.sscA2.id)).toHaveLength(1);
    });

    it('a champion of another organisation cannot be added as facilitator', async () => {
      await expect(
        w.t.asUser(USERS.sscA.id, `INSERT INTO ssc_session_facilitators (session_id, champion_id) VALUES ($1, $2)`,
          [sessionA, w.champions.sscB])
      ).rejects.toThrow(/organisation/);
    });
  });

  describe('training and registry', () => {
    it('coordinators create any cycle; programme officers only leadership cycles; others none', async () => {
      const add = (userId: string, type: string) =>
        w.t.asUser(userId, `INSERT INTO ssc_training_cycles (title, type, start_date, end_date) VALUES ('C', $1, '2026-09-01', '2026-09-03')`, [type]);
      await add(USERS.coordinator.id, 'initial');
      await add(USERS.programmeOfficer.id, 'advanced_leadership');
      await expect(add(USERS.programmeOfficer.id, 'initial')).rejects.toThrow(/row-level security/);
      for (const u of [USERS.supervisorA, USERS.sscA, USERS.meOfficer, USERS.viewer]) {
        await expect(add(u.id, 'initial')).rejects.toThrow(/row-level security|permission denied/);
      }
    });

    it('champion records: own, own organisation for supervisors, all for coordinators', async () => {
      const names = async (userId: string) =>
        (await w.t.asUser<{ full_name: string }>(userId, `SELECT full_name FROM ssc_champions ORDER BY full_name`)).map((r) => r.full_name);
      expect(await names(USERS.sscA.id)).toEqual(['Champion A']);
      expect(await names(USERS.supervisorA.id)).toEqual(['Champion A', 'Champion A2']);
      expect(await names(USERS.coordinator.id)).toEqual(['Champion A', 'Champion A2', 'Champion B']);
      expect(await names(USERS.viewer.id)).toEqual([]);
      expect(await names(USERS.meOfficer.id)).toEqual([]);
    });
  });

  describe('settings', () => {
    it('only coordinators change Sawa Sawa settings, and the change is audited', async () => {
      const set = (userId: string) =>
        w.t.asUser<{ key: string }>(userId,
          `UPDATE core_settings SET value = '120'::jsonb WHERE key = 'sawasawa.retention_window_days' RETURNING key`);
      expect(await set(USERS.supervisorA.id)).toHaveLength(0);
      expect(await set(USERS.meOfficer.id)).toHaveLength(0);
      expect(await set(USERS.coordinator.id)).toHaveLength(1);
      const audit = await w.t.asOwner(`SELECT 1 FROM core_audit_log WHERE entity_type = 'core_settings' AND actor_user_id = $1`,
        [USERS.coordinator.id]);
      expect(audit).toHaveLength(1);
      await w.t.asOwner(`UPDATE core_settings SET value = '90'::jsonb WHERE key = 'sawasawa.retention_window_days'`);
    });

    it('coordinators cannot change settings outside Sawa Sawa', async () => {
      const rows = await w.t.asUser(USERS.coordinator.id,
        `UPDATE core_settings SET value = '1'::jsonb WHERE key = 'files.max_bytes' RETURNING key`);
      expect(rows).toHaveLength(0);
    });
  });
});
