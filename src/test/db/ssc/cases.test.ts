// @vitest-environment node
import { describe, it, expect, beforeAll } from 'vitest';
import { createSscWorld, createCase, USERS, hoursAgo, daysAgo, isoDate, type SscWorld } from './fixtures';

describe('Sawa Sawa cases', () => {
  let w: SscWorld;
  beforeAll(async () => {
    w = await createSscWorld();
  });

  const setStatus = (userId: string, caseId: string, status: string, extra = '') =>
    w.t.asUser(userId, `UPDATE ssc_cases SET status = $2 ${extra} WHERE id = $1`, [caseId, status]);

  describe('status flow and events', () => {
    it('moves forward only, needs a first response, logs every change and cannot reopen', async () => {
      const { id } = await createCase(w, { organisationId: w.orgA, championId: w.champions.sscA, asUserId: USERS.sscA.id, identifiedAt: hoursAgo(2) });

      await expect(setStatus(USERS.sscA.id, id, 'referred')).rejects.toThrow(/Document and respond/);
      await setStatus(USERS.sscA.id, id, 'documented');
      const [{ documented_at }] = await w.t.asOwner<{ documented_at: Date | null }>(`SELECT documented_at FROM ssc_cases WHERE id = $1`, [id]);
      expect(documented_at).not.toBeNull();

      await expect(setStatus(USERS.sscA.id, id, 'responded')).rejects.toThrow(/first response/);
      await setStatus(USERS.sscA.id, id, 'responded', `, first_response_at = now(), first_response_type = 'legal_advice'`);
      await expect(setStatus(USERS.sscA.id, id, 'documented')).rejects.toThrow(/only move forward/);
      await setStatus(USERS.sscA.id, id, 'referred');
      await setStatus(USERS.sscA.id, id, 'closed');
      await expect(setStatus(USERS.supervisorA.id, id, 'filed')).rejects.toThrow(/cannot change status/);

      const events = await w.t.asUser<{ event_type: string; from_status: string | null; to_status: string }>(
        USERS.sscA.id, `SELECT event_type, from_status, to_status FROM ssc_case_events WHERE case_id = $1 ORDER BY occurred_at, created_at`, [id]);
      expect(events.map((e) => `${e.event_type}:${e.from_status ?? ''}>${e.to_status}`)).toEqual([
        'created:>identified', 'status_change:identified>documented', 'status_change:documented>responded',
        'status_change:responded>referred', 'status_change:referred>closed',
      ]);
      const [{ closed_at }] = await w.t.asOwner<{ closed_at: Date | null }>(`SELECT closed_at FROM ssc_cases WHERE id = $1`, [id]);
      expect(closed_at).not.toBeNull();
    });

    it('users may add follow-ups and notes but cannot forge status events', async () => {
      const { id } = await createCase(w, { organisationId: w.orgA, championId: w.champions.sscA });
      await w.t.asUser(USERS.sscA.id, `INSERT INTO ssc_case_events (case_id, event_type, note) VALUES ($1, 'follow_up', 'Called back')`, [id]);
      await expect(
        w.t.asUser(USERS.sscA.id, `INSERT INTO ssc_case_events (case_id, event_type, to_status) VALUES ($1, 'status_change', 'closed')`, [id])
      ).rejects.toThrow(/row-level security/);
      await expect(
        w.t.asUser(USERS.sscB.id, `INSERT INTO ssc_case_events (case_id, event_type, note) VALUES ($1, 'note', 'x')`, [id])
      ).rejects.toThrow(/row-level security/);
    });

    it('refuses a future identification time and unexplained backdating', async () => {
      await expect(
        createCase(w, { organisationId: w.orgA, championId: w.champions.sscA, identifiedAt: new Date(Date.now() + 3_600_000) })
      ).rejects.toThrow(/future/);
      await expect(
        w.t.asOwner(
          `INSERT INTO ssc_cases (survivor_pseudonym_id, organisation_id, handling_champion_id, case_type_id, survivor_sex, survivor_age_band, identified_at)
           SELECT pseudonym_id, organisation_id, $2, $3, 'female', '20_24', now() - interval '3 days'
           FROM ssc_private.survivors WHERE organisation_id = $1 LIMIT 1`,
          [w.orgA, w.champions.sscA, w.caseTypeId])
      ).rejects.toThrow(/backdating reason/);
      // Within the grace period no reason is needed.
      await createCase(w, { organisationId: w.orgA, championId: w.champions.sscA, identifiedAt: hoursAgo(20) });
    });

    it('never lets a case change organisation or survivor', async () => {
      const { id } = await createCase(w, { organisationId: w.orgA, championId: w.champions.sscA });
      await expect(
        w.t.asOwner(`UPDATE ssc_cases SET organisation_id = $2 WHERE id = $1`, [id, w.orgB])
      ).rejects.toThrow(/cannot change|must belong/);
      await expect(
        w.t.asUser(USERS.supervisorA.id, `UPDATE ssc_cases SET organisation_id = $2 WHERE id = $1`, [id, w.orgB])
      ).rejects.toThrow(/permission denied/);
    });
  });

  describe('referrals and completeness', () => {
    it('a received legal or health service sets the first service time', async () => {
      const identified = daysAgo(5);
      const { id } = await createCase(w, { organisationId: w.orgA, championId: w.champions.sscA, identifiedAt: identified });
      await w.t.asUser(USERS.sscA.id,
        `INSERT INTO ssc_referrals (case_id, service_type, referral_date) VALUES ($1, 'psychosocial', $2)`, [id, isoDate(daysAgo(4))]);
      let [{ first_service_at }] = await w.t.asOwner<{ first_service_at: Date | null }>(`SELECT first_service_at FROM ssc_cases WHERE id = $1`, [id]);
      expect(first_service_at).toBeNull();

      const [{ id: ref }] = await w.t.asUser<{ id: string }>(USERS.sscA.id,
        `INSERT INTO ssc_referrals (case_id, service_type, referral_date) VALUES ($1, 'health', $2) RETURNING id`, [id, isoDate(daysAgo(4))]);
      await w.t.asUser(USERS.sscA.id,
        `UPDATE ssc_referrals SET feedback_status = 'received_service', service_received_on = $2 WHERE id = $1`, [ref, isoDate(daysAgo(2))]);
      [{ first_service_at }] = await w.t.asOwner<{ first_service_at: Date | null }>(`SELECT first_service_at FROM ssc_cases WHERE id = $1`, [id]);
      expect(isoDate(new Date(first_service_at!))).toBe(isoDate(daysAgo(2)));
    });

    it('a case is complete only when documented, referred, followed up and closed', async () => {
      const { id } = await createCase(w, { organisationId: w.orgA, championId: w.champions.sscA, identifiedAt: hoursAgo(10) });
      const complete = async () =>
        (await w.t.asUser<{ complete: boolean }>(USERS.sscA.id, `SELECT complete FROM ssc_case_completeness WHERE case_id = $1`, [id]))[0].complete;
      await setStatus(USERS.sscA.id, id, 'responded', `, first_response_at = now(), first_response_type = 'referral'`);
      await w.t.asUser(USERS.sscA.id, `INSERT INTO ssc_referrals (case_id, service_type, referral_date) VALUES ($1, 'legal', $2)`, [id, isoDate(new Date())]);
      await setStatus(USERS.sscA.id, id, 'closed');
      expect(await complete()).toBe(false);
      await w.t.asUser(USERS.sscA.id, `INSERT INTO ssc_case_events (case_id, event_type) VALUES ($1, 'follow_up')`, [id]);
      expect(await complete()).toBe(true);
      // Other people's cases are invisible in the view too.
      expect(await w.t.asUser(USERS.sscB.id, `SELECT 1 FROM ssc_case_completeness WHERE case_id = $1`, [id])).toEqual([]);
    });
  });

  describe('survivor storage', () => {
    it('stores only under a pseudonym issued to that caller, once, and loads ciphertext for the service role', async () => {
      const [{ p }] = await w.t.asUser<{ p: string }>(USERS.sscA.id, `SELECT ssc_authorise_survivor_create($1) AS p`, [w.orgA]);
      await expect(
        w.t.asService(`SELECT ssc_store_survivor($1, $2, 'v1:a:b', NULL)`, [p, USERS.sscB.id])
      ).rejects.toThrow(/Unknown or expired/);
      await w.t.asService(`SELECT ssc_store_survivor($1, $2, 'v1:a:b', 'v1:c:d')`, [p, USERS.sscA.id]);
      await expect(
        w.t.asService(`SELECT ssc_store_survivor($1, $2, 'v1:a:b', NULL)`, [p, USERS.sscA.id])
      ).rejects.toThrow(/Unknown or expired/);
      expect(await w.t.asService(`SELECT * FROM ssc_load_survivor($1)`, [p])).toEqual([{ name_enc: 'v1:a:b', contact_enc: 'v1:c:d' }]);
      await expect(
        w.t.asUser(USERS.sscA.id, `SELECT ssc_store_survivor($1, $2, 'v1:a:b', NULL)`, [p, USERS.sscA.id])
      ).rejects.toThrow(/permission denied/);

      const created = await w.t.asOwner(`SELECT 1 FROM core_audit_log WHERE entity_type = 'ssc_survivor' AND entity_id = $1 AND action = 'create'`, [p]);
      expect(created).toHaveLength(1);
    });

    it('refuses plaintext in the encrypted columns', async () => {
      await expect(
        w.t.asOwner(`INSERT INTO ssc_private.survivors (pseudonym_id, organisation_id, name_enc) VALUES ('SV-PLAIN001', $1, 'Jane Doe')`, [w.orgA])
      ).rejects.toThrow(/check constraint/);
    });
  });
});

describe('48-hour rapid response clock', () => {
  let w: SscWorld;
  const now = new Date();
  const scan = async (at = now) =>
    w.t.asService<{ case_id: string; stage: string; recipients: string[] }>(
      `SELECT case_id, stage, recipients FROM ssc_rapid_response_scan($1)`, [at.toISOString()]);
  const byCase = (rows: Awaited<ReturnType<typeof scan>>, id: string) => rows.find((r) => r.case_id === id);

  let fresh: string, at30: string, at40: string, at50: string, answered: string, closed: string;

  beforeAll(async () => {
    w = await createSscWorld();
    const mk = async (hours: number) =>
      (await createCase(w, { organisationId: w.orgA, championId: w.champions.sscA, identifiedAt: hoursAgo(hours, now.getTime()) })).id;
    fresh = await mk(10);
    at30 = await mk(30);
    at40 = await mk(40);
    at50 = await mk(50);
    answered = await mk(50);
    await w.t.asOwner(`UPDATE ssc_cases SET first_response_at = identified_at + interval '20 hours', first_response_type = 'intervention' WHERE id = $1`, [answered]);
    closed = await mk(50);
    await w.t.asOwner(`UPDATE ssc_cases SET status = 'filed' WHERE id = $1`, [closed]);
  });

  it('is not callable by signed-in users', async () => {
    await expect(w.t.asUser(USERS.coordinator.id, `SELECT * FROM ssc_rapid_response_scan(now())`)).rejects.toThrow(/permission denied/);
  });

  it('alerts the SSC at 24h, the SSC and supervisor at 36h, and marks a breach at 48h', async () => {
    const rows = await scan();
    expect(byCase(rows, fresh)).toBeUndefined();
    expect(byCase(rows, at30)).toMatchObject({ stage: '24h', recipients: [USERS.sscA.id] });
    expect(byCase(rows, at40)?.stage).toBe('36h');
    expect(byCase(rows, at40)?.recipients.sort()).toEqual([USERS.sscA.id, USERS.supervisorA.id].sort());
    expect(byCase(rows, at50)?.stage).toBe('48h');
    expect(byCase(rows, at50)?.recipients.sort()).toEqual([USERS.sscA.id, USERS.supervisorA.id].sort());
    expect(byCase(rows, answered)).toBeUndefined();
    expect(byCase(rows, closed)).toBeUndefined();

    const [{ rr_breached_at, identified_at }] = await w.t.asOwner<{ rr_breached_at: Date; identified_at: Date }>(
      `SELECT rr_breached_at, identified_at FROM ssc_cases WHERE id = $1`, [at50]);
    expect(new Date(rr_breached_at).getTime() - new Date(identified_at).getTime()).toBe(48 * 3_600_000);
    // The supervisor of another organisation is never told.
    expect(rows.flatMap((r) => r.recipients)).not.toContain(USERS.supervisorB.id);
  });

  it('a breached case is not reported again', async () => {
    expect(byCase(await scan(), at50)).toBeUndefined();
  });

  it('only configured response types stop the clock', async () => {
    const id = (await createCase(w, { organisationId: w.orgA, championId: w.champions.sscA, identifiedAt: hoursAgo(30, now.getTime()) })).id;
    await w.t.asOwner(`UPDATE ssc_cases SET first_response_at = identified_at + interval '1 hour', first_response_type = 'referral' WHERE id = $1`, [id]);
    expect(byCase(await scan(), id)).toBeUndefined();
    await w.t.asOwner(`UPDATE core_settings SET value = '["legal_advice"]'::jsonb WHERE key = 'sawasawa.rr_stop_types'`);
    expect(byCase(await scan(), id)?.stage).toBe('24h');
    await w.t.asOwner(`UPDATE core_settings SET value = '["legal_advice","referral","intervention"]'::jsonb WHERE key = 'sawasawa.rr_stop_types'`);
  });
});
