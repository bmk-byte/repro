// @vitest-environment node
import { describe, it, expect, beforeAll } from 'vitest';
import { createTestDb, seedUser, CORE_MIGRATIONS, type TestDb } from './harness';

const id = (n: number) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const ALICE = { id: id(1), email: 'alice@example.org' };
const BOB = { id: id(2), email: 'bob@example.org' };
const ADMIN = { id: id(3), email: 'admin@afyanahaki.org', isAdmin: true };

describe('core notifications', () => {
  let t: TestDb;

  beforeAll(async () => {
    t = await createTestDb(CORE_MIGRATIONS);
    for (const u of [ALICE, BOB, ADMIN]) await seedUser(t, u);
    await t.asService(
      `INSERT INTO core_notifications (user_id, module, type, title, link) VALUES ($1, 'repropulse', 'repropulse.test', 'For Alice', '/cases')`,
      [ALICE.id]
    );
  });

  it('shows users only their own notifications', async () => {
    expect(await t.asUser(ALICE.id, `SELECT title FROM core_notifications`)).toEqual([{ title: 'For Alice' }]);
    expect(await t.asUser(BOB.id, `SELECT title FROM core_notifications`)).toEqual([]);
    expect(await t.asAnon(`SELECT 1 FROM core_notifications`).catch((e) => e.message)).toMatch(/permission denied/);
  });

  it('lets users mark their own as read, and change nothing else', async () => {
    await t.asUser(ALICE.id, `UPDATE core_notifications SET read_at = now()`);
    const [row] = await t.asOwner<{ read: boolean }>(`SELECT read_at IS NOT NULL AS read FROM core_notifications`);
    expect(row.read).toBe(true);
    await expect(t.asUser(ALICE.id, `UPDATE core_notifications SET title = 'changed'`)).rejects.toThrow(/permission denied/);
    // Bob's update matches no rows.
    await t.asUser(BOB.id, `UPDATE core_notifications SET read_at = NULL`);
    const [still] = await t.asOwner<{ read: boolean }>(`SELECT read_at IS NOT NULL AS read FROM core_notifications`);
    expect(still.read).toBe(true);
  });

  it('does not let browsers create notifications', async () => {
    await expect(
      t.asUser(ALICE.id, `INSERT INTO core_notifications (user_id, module, type, title) VALUES ($1, 'repropulse', 'repropulse.test', 'x')`, [BOB.id])
    ).rejects.toThrow(/permission denied/);
  });

  it('refuses links that leave the app', async () => {
    await expect(
      t.asService(`INSERT INTO core_notifications (user_id, module, type, title, link) VALUES ($1, 'repropulse', 'repropulse.test', 'x', 'https://evil.example')`, [ALICE.id])
    ).rejects.toThrow(/check constraint/);
  });

  it('claims each delivery once, so re-run jobs send nothing new', async () => {
    const claim = async () =>
      (await t.asService<{ ok: boolean }>(`SELECT core_claim_delivery('case:1:rr24', $1, 'email') AS ok`, [ALICE.id]))[0].ok;
    expect(await claim()).toBe(true);
    expect(await claim()).toBe(false);
    const [other] = await t.asService<{ ok: boolean }>(`SELECT core_claim_delivery('case:1:rr24', $1, 'in_app') AS ok`, [ALICE.id]);
    expect(other.ok).toBe(true);
  });

  it('keeps delivery claims and scheduler runs away from browsers', async () => {
    await expect(t.asUser(ALICE.id, `SELECT core_claim_delivery('k', $1, 'email')`, [ALICE.id])).rejects.toThrow(/permission denied/);
    expect(await t.asUser(ALICE.id, `SELECT 1 FROM core_notification_deliveries`)).toEqual([]);
    expect((await t.asUser(ADMIN.id, `SELECT 1 FROM core_notification_deliveries`)).length).toBeGreaterThan(0);
    await t.asService(`INSERT INTO core_scheduler_runs (job) VALUES ('heartbeat')`);
    expect(await t.asUser(ALICE.id, `SELECT 1 FROM core_scheduler_runs`)).toEqual([]);
    expect(await t.asUser(ADMIN.id, `SELECT job FROM core_scheduler_runs`)).toEqual([{ job: 'heartbeat' }]);
  });
});
