// @vitest-environment node
import { describe, it, expect, beforeAll } from 'vitest';
import { seedUser } from '../harness';
import { createSscWorld, USERS, uid, type SscWorld } from './fixtures';

describe('Sawa Sawa training and certification', () => {
  let w: SscWorld;
  let cycle: string;
  const participants: Record<string, string> = {};

  beforeAll(async () => {
    w = await createSscWorld();
    [{ id: cycle }] = await w.t.asUser<{ id: string }>(USERS.coordinator.id,
      `INSERT INTO ssc_training_cycles (title, type, start_date, end_date, pass_mark)
       VALUES ('Initial 2026', 'initial', '2026-09-01', '2026-09-03', 60) RETURNING id`);
    for (const [key, champion] of Object.entries(w.champions)) {
      [{ id: participants[key] }] = await w.t.asUser<{ id: string }>(USERS.coordinator.id,
        `INSERT INTO ssc_training_participants (cycle_id, champion_id) VALUES ($1, $2) RETURNING id`, [cycle, champion]);
    }
    const attend = (p: string, days: string[]) =>
      Promise.all(days.map((d) => w.t.asUser(USERS.coordinator.id,
        `INSERT INTO ssc_training_attendance (participant_id, day, present) VALUES ($1, $2, true)`, [p, d])));
    const allDays = ['2026-09-01', '2026-09-02', '2026-09-03'];
    // sscA: every day, passed. sscA2: missed a day, passed. sscB: every day, failed.
    await attend(participants.sscA, allDays);
    await attend(participants.sscA2, allDays.slice(0, 2));
    await attend(participants.sscB, allDays);
    for (const [key, score] of [['sscA', 75], ['sscA2', 90], ['sscB', 40]] as const) {
      await w.t.asUser(USERS.coordinator.id, `INSERT INTO ssc_assessments (participant_id, score) VALUES ($1, $2)`, [participants[key], score]);
    }
  });

  const statusOf = async (champion: string) =>
    (await w.t.asOwner<{ certification_status: string }>(`SELECT certification_status FROM ssc_champions WHERE id = $1`, [champion]))[0].certification_status;

  it('certifies only those who attended every day and passed', async () => {
    await expect(w.t.asUser(USERS.supervisorA.id, `SELECT ssc_evaluate_certification($1)`, [cycle])).rejects.toThrow(/Only coordinators/);
    const [{ n }] = await w.t.asUser<{ n: number }>(USERS.coordinator.id, `SELECT ssc_evaluate_certification($1) AS n`, [cycle]);
    expect(n).toBe(3);
    expect(await statusOf(w.champions.sscA)).toBe('certified');
    expect(await statusOf(w.champions.sscA2)).toBe('not_certified');
    expect(await statusOf(w.champions.sscB)).toBe('not_certified');
  });

  it('a coordinator override needs a reason, is audited and survives re-evaluation', async () => {
    const [{ id: cert }] = await w.t.asOwner<{ id: string }>(`SELECT id FROM ssc_certifications WHERE participant_id = $1`, [participants.sscA2]);
    await expect(
      w.t.asUser(USERS.supervisorA.id, `SELECT ssc_override_certification($1, 'certified', 'Medical absence')`, [cert])
    ).rejects.toThrow(/Only coordinators/);
    await expect(
      w.t.asUser(USERS.coordinator.id, `SELECT ssc_override_certification($1, 'certified', '')`, [cert])
    ).rejects.toThrow(/needs a reason/);
    await w.t.asUser(USERS.coordinator.id, `SELECT ssc_override_certification($1, 'certified', 'Medical absence, made up the day')`, [cert]);
    await w.t.asUser(USERS.coordinator.id, `SELECT ssc_evaluate_certification($1)`, [cycle]);
    expect(await statusOf(w.champions.sscA2)).toBe('certified');

    const audit = await w.t.asOwner<{ actor_user_id: string; changed_fields: { reason: string } }>(
      `SELECT actor_user_id, changed_fields FROM core_audit_log WHERE entity_type = 'ssc_certification_override'`);
    expect(audit).toHaveLength(1);
    expect(audit[0].actor_user_id).toBe(USERS.coordinator.id);
    expect(audit[0].changed_fields.reason).toMatch(/Medical absence/);
  });

  it('anyone can verify a certificate by code, seeing name, cycle and status only', async () => {
    const [{ code }] = await w.t.asOwner<{ code: string }>(`SELECT verification_code AS code FROM ssc_certifications WHERE participant_id = $1`, [participants.sscA]);
    expect(code).toMatch(/^[0-9A-F]{12}$/);
    const rows = await w.t.asAnon<Record<string, unknown>>(`SELECT * FROM ssc_verify_certificate($1)`, [code.toLowerCase()]);
    expect(rows).toHaveLength(1);
    expect(Object.keys(rows[0]).sort()).toEqual(['certified_at', 'cycle_title', 'cycle_type', 'full_name', 'status']);
    expect(rows[0]).toMatchObject({ full_name: 'Champion A', status: 'certified' });
    expect(await w.t.asAnon(`SELECT * FROM ssc_verify_certificate('ABC')`)).toEqual([]);
    await expect(w.t.asAnon(`SELECT * FROM ssc_certifications`)).rejects.toThrow(/permission denied/);
  });

  it('participants see their own training records; other SSCs do not', async () => {
    const own = await w.t.asUser(USERS.sscA.id, `SELECT 1 FROM ssc_training_attendance`);
    expect(own).toHaveLength(3);
    const certs = await w.t.asUser<{ champion_id: string }>(USERS.sscB.id, `SELECT champion_id FROM ssc_certifications`);
    expect(certs.map((c) => c.champion_id)).toEqual([w.champions.sscB]);
  });
});

describe('Sawa Sawa registration approval', () => {
  let w: SscWorld;
  const applicant = { id: uid(201), email: 'new.champion@example.org' };

  beforeAll(async () => {
    w = await createSscWorld();
    await seedUser(w.t, applicant);
    // A pilot champion imported before they had an account.
    await w.t.asOwner(`INSERT INTO ssc_champions (full_name, email, organisation_id) VALUES ('New Champion', $1, $2)`, [applicant.email, w.orgA]);
  });

  it('a user asks to join; only that organisation’s supervisor approves; the role and champion link follow', async () => {
    const [{ id: req }] = await w.t.asUser<{ id: string }>(applicant.id,
      `INSERT INTO ssc_registration_requests (organisation_id, full_name) VALUES ($1, 'New Champion') RETURNING id`, [w.orgA]);
    await expect(
      w.t.asUser(applicant.id, `INSERT INTO ssc_registration_requests (user_id, organisation_id, full_name, status) VALUES ($1, $2, 'X Y', 'approved')`,
        [applicant.id, w.orgB])
    ).rejects.toThrow(/row-level security/);

    expect(await w.t.asUser(USERS.supervisorB.id, `SELECT 1 FROM ssc_registration_requests`)).toEqual([]);
    await expect(w.t.asUser(USERS.supervisorB.id, `SELECT ssc_review_registration($1, true)`, [req])).rejects.toThrow(/partner supervisor/);
    await expect(w.t.asUser(USERS.coordinator.id, `SELECT ssc_review_registration($1, true)`, [req])).rejects.toThrow(/partner supervisor/);
    await w.t.asUser(USERS.supervisorA.id, `SELECT ssc_review_registration($1, true, 'Welcome')`, [req]);

    const roles = await w.t.asOwner<{ role: string; source: string; organisation_id: string }>(
      `SELECT role, source, organisation_id FROM core_user_module_roles WHERE user_id = $1 AND module = 'sawasawa'`, [applicant.id]);
    expect(roles).toEqual([{ role: 'ssc', source: 'approval', organisation_id: w.orgA }]);
    const champions = await w.t.asOwner<{ user_id: string }>(`SELECT user_id FROM ssc_champions WHERE lower(email) = $1`, [applicant.email]);
    expect(champions).toEqual([{ user_id: applicant.id }]);
    await expect(w.t.asUser(USERS.supervisorA.id, `SELECT ssc_review_registration($1, true)`, [req])).rejects.toThrow(/No pending request/);
  });

  it('a rejected request grants nothing', async () => {
    const other = { id: uid(202), email: 'someone@example.org' };
    await seedUser(w.t, other);
    const [{ id: req }] = await w.t.asUser<{ id: string }>(other.id,
      `INSERT INTO ssc_registration_requests (organisation_id, full_name) VALUES ($1, 'Some One') RETURNING id`, [w.orgB]);
    await w.t.asUser(USERS.supervisorB.id, `SELECT ssc_review_registration($1, false, 'Not a pilot district')`, [req]);
    expect(await w.t.asOwner(`SELECT 1 FROM core_user_module_roles WHERE user_id = $1 AND module = 'sawasawa'`, [other.id])).toEqual([]);
    expect(await w.t.asOwner(`SELECT 1 FROM ssc_champions WHERE user_id = $1`, [other.id])).toEqual([]);
  });
});
