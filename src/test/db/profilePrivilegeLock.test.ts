// @vitest-environment node
import { describe, it, expect, beforeEach } from 'vitest';
import { createTestDb, seedUser, type TestDb } from './harness';

const FIX = '20261207090000_enforce_privileged_profile_column_lock.sql';
const USER = '00000000-0000-0000-0000-000000000001';
const ADMIN = '00000000-0000-0000-0000-000000000002';

type Flags = { is_admin: boolean; is_moderator: boolean; is_scorecard_editor: boolean; role: string; full_name: string | null };

const selfEscalate = (t: TestDb) =>
  t.asUser<Flags>(
    USER,
    `UPDATE profiles
        SET is_admin = true, is_moderator = true, is_scorecard_editor = true, role = 'admin', full_name = 'New name'
      WHERE id = auth.uid()
      RETURNING is_admin, is_moderator, is_scorecard_editor, role, full_name`
  );

describe('privileged profile columns', () => {
  it('reproduces the live flaw: without the fix a user can make themselves admin', async () => {
    const t = await createTestDb([]);
    await seedUser(t, { id: USER, email: 'someone@example.org' });

    const [row] = await selfEscalate(t);
    expect(row.is_admin).toBe(true);
    expect(row.is_scorecard_editor).toBe(true);
  });

  describe('with the fix applied', () => {
    let t: TestDb;
    beforeEach(async () => {
      t = await createTestDb([FIX]);
      await seedUser(t, { id: USER, email: 'someone@example.org' });
      await seedUser(t, { id: ADMIN, email: 'kuteesa@afyanahaki.org', isAdmin: true });
    });

    it('reverts every privileged column a user sets on their own profile', async () => {
      const [row] = await selfEscalate(t);
      expect(row).toMatchObject({ is_admin: false, is_moderator: false, is_scorecard_editor: false, role: 'user' });
    });

    it('still lets users edit their ordinary profile fields', async () => {
      const [row] = await selfEscalate(t);
      expect(row.full_name).toBe('New name');
    });

    it('still lets an admin grant scorecard editor through the admin function', async () => {
      await t.asUser(ADMIN, `SELECT admin_set_scorecard_editor('someone@example.org', true)`);
      const [row] = await t.asOwner<Flags>(`SELECT is_scorecard_editor FROM profiles WHERE id = $1`, [USER]);
      expect(row.is_scorecard_editor).toBe(true);
    });

    it('refuses the admin function to non-admins', async () => {
      await expect(t.asUser(USER, `SELECT admin_set_scorecard_editor('someone@example.org', true)`)).rejects.toThrow(
        /Only admins/
      );
    });

    it('still lets the service role (Edge Functions) change privileged columns', async () => {
      const [row] = await t.asService<Flags>(
        `UPDATE profiles SET is_scorecard_editor = true WHERE id = $1 RETURNING is_scorecard_editor`,
        [USER]
      );
      expect(row.is_scorecard_editor).toBe(true);
    });
  });
});
