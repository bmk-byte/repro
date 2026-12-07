// @vitest-environment node
import { describe, it, expect, beforeAll } from 'vitest';
import { createTestDb, seedUser, CORE_MIGRATIONS, type TestDb } from './harness';

const id = (n: number) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;

// Every kind of user that exists today.
const USERS = {
  member: { id: id(1), email: 'member@example.org' },
  afyaModerator: { id: id(2), email: 'mod@afyanahaki.org', isModerator: true },
  partnerModerator: { id: id(3), email: 'lead@cehurd.org', isModerator: true, organization: 'CENTER FOR HEALTH, HUMAN RIGHTS AND DEVELOPMENT (CEHURD)' },
  partnerModeratorUnmatched: { id: id(4), email: 'x@unknown-ngo.org', isModerator: true, organization: 'Some NGO Nobody Listed' },
  afyaAdmin: { id: id(5), email: 'admin@afyanahaki.org', isAdmin: true },
  externalAdmin: { id: id(6), email: 'admin@example.org', isAdmin: true },
  scorecardEditor: { id: id(7), email: 'editor@afyanahaki.org', isScorecardEditor: true },
  everything: { id: id(8), email: 'all@afyanahaki.org', isModerator: true, isAdmin: true, isScorecardEditor: true },
};

// Old check -> the module roles that must be equivalent.
const PARITY: Array<[string, string, string[]]> = [
  ['current_user_is_moderator()', 'repropulse', ['moderator', 'partner_moderator', 'admin']],
  ['current_user_is_admin()', 'repropulse', ['admin']],
  ['is_afyanahaki_moderator()', 'repropulse', ['moderator']],
  ['is_partner_moderator()', 'repropulse', ['partner_moderator']],
  ['is_scorecard_editor()', 'scorecard', ['editor']],
];

async function expectParity(t: TestDb, userId: string) {
  for (const [legacy, module, roles] of PARITY) {
    const [row] = await t.asUser<{ legacy: boolean; current: boolean }>(
      userId,
      `SELECT ${legacy} AS legacy, core_has_module_role($1, $2::text[]) AS current`,
      [module, roles]
    );
    expect({ user: userId, check: legacy, result: row.current }).toEqual({ user: userId, check: legacy, result: row.legacy });
  }
}

describe('module roles keep existing access exactly', () => {
  it('backfills existing users with the same access (users created before the migration)', async () => {
    const t = await createTestDb(CORE_MIGRATIONS, {
      beforeMigrations: async (db) => {
        for (const u of Object.values(USERS)) await seedUser(db, u);
      },
    });
    for (const u of Object.values(USERS)) await expectParity(t, u.id);
  });

  it('gives new users the same access (users created after the migration)', async () => {
    const t = await createTestDb(CORE_MIGRATIONS);
    for (const u of Object.values(USERS)) await seedUser(t, u);
    for (const u of Object.values(USERS)) await expectParity(t, u.id);
  });

  it('stays in step when admins change flags through the existing admin screens', async () => {
    const t = await createTestDb(CORE_MIGRATIONS);
    for (const u of Object.values(USERS)) await seedUser(t, u);

    await t.asUser(USERS.afyaAdmin.id, `SELECT admin_set_moderator('member@example.org', true)`);
    await expectParity(t, USERS.member.id);
    await t.asUser(USERS.afyaAdmin.id, `SELECT admin_set_scorecard_editor('member@example.org', true)`);
    await expectParity(t, USERS.member.id);
    await t.asUser(USERS.afyaAdmin.id, `SELECT admin_set_admin('member@example.org', true)`);
    await expectParity(t, USERS.member.id);

    await t.asUser(USERS.afyaAdmin.id, `SELECT admin_set_moderator('mod@afyanahaki.org', false)`);
    await expectParity(t, USERS.afyaModerator.id);
    await t.asUser(USERS.afyaAdmin.id, `SELECT admin_set_scorecard_editor('editor@afyanahaki.org', false)`);
    await expectParity(t, USERS.scorecardEditor.id);
  });

  it('scopes partner moderators to their matched organisation', async () => {
    const t = await createTestDb(CORE_MIGRATIONS);
    for (const u of Object.values(USERS)) await seedUser(t, u);
    const [row] = await t.asOwner<{ name: string }>(
      `SELECT o.name FROM core_user_module_roles r JOIN core_organisations o ON o.id = r.organisation_id
        WHERE r.user_id = $1 AND r.role = 'partner_moderator' AND r.revoked_at IS NULL`,
      [USERS.partnerModerator.id]
    );
    expect(row.name).toBe('CENTER FOR HEALTH, HUMAN RIGHTS AND DEVELOPMENT (CEHURD)');
  });

  it('never treats an unmatched partner moderator as covering every organisation', async () => {
    const t = await createTestDb(CORE_MIGRATIONS);
    for (const u of Object.values(USERS)) await seedUser(t, u);
    const [kelin] = await t.asOwner<{ id: string }>(`SELECT id FROM core_organisations WHERE name = 'KELIN'`);
    const [row] = await t.asUser<{ anywhere: boolean; inKelin: boolean }>(
      USERS.partnerModeratorUnmatched.id,
      `SELECT core_has_module_role('repropulse', ARRAY['partner_moderator']) AS anywhere,
              core_has_module_role('repropulse', ARRAY['partner_moderator'], $1) AS "inKelin"`,
      [kelin.id]
    );
    // Still a partner moderator (parity), but tied to no organisation.
    expect(row).toEqual({ anywhere: true, inKelin: false });
  });
});

describe('organisations', () => {
  let t: TestDb;
  beforeAll(async () => {
    t = await createTestDb(CORE_MIGRATIONS, {
      beforeMigrations: async (db) => {
        await seedUser(db, { id: id(11), email: 'a@ff.org', organization: 'Femme Forte Uganda' });
        await seedUser(db, { id: id(12), email: 'b@x.org', organization: ' cehurd ' });
        await seedUser(db, { id: id(13), email: 'c@afyanahaki.org' });
        await seedUser(db, { id: id(14), email: 'd@x.org', organization: 'Random Local NGO' });
      },
    });
  });

  const orgOf = async (userId: string) => {
    const [row] = await t.asOwner<{ name: string | null }>(
      `SELECT o.name FROM profiles p LEFT JOIN core_organisations o ON o.id = p.organisation_id WHERE p.id = $1`,
      [userId]
    );
    return row.name;
  };

  it('matches free-text names, aliases and acronyms, ignoring case and spacing', async () => {
    expect(await orgOf(id(11))).toBe('FEMME FORTE');
    expect(await orgOf(id(12))).toBe('CENTER FOR HEALTH, HUMAN RIGHTS AND DEVELOPMENT (CEHURD)');
  });

  it('places Afya na Haki staff by email domain', async () => {
    expect(await orgOf(id(13))).toBe('Afya na Haki');
  });

  it('leaves unknown names unmatched and lists them for admins', async () => {
    expect(await orgOf(id(14))).toBeNull();
    const rows = await t.asOwner<{ organisation_text: string }>(`SELECT organisation_text FROM core_unmatched_organisation_names`);
    expect(rows.map((r) => r.organisation_text)).toEqual(['Random Local NGO']);
  });

  it('keeps organisation_id out of users’ own hands', async () => {
    const [afya] = await t.asOwner<{ id: string }>(`SELECT id FROM core_organisations WHERE name = 'Afya na Haki'`);
    const [row] = await t.asUser<{ organisation_id: string | null }>(
      id(14),
      `UPDATE profiles SET organisation_id = $1 WHERE id = auth.uid() RETURNING organisation_id`,
      [afya.id]
    );
    expect(row.organisation_id).toBeNull();
  });
});

describe('granting module roles', () => {
  let t: TestDb;
  beforeAll(async () => {
    t = await createTestDb(CORE_MIGRATIONS);
    for (const u of Object.values(USERS)) await seedUser(t, u);
    // Phase 2 adds the real Sawa Sawa roles; one stand-in is enough here.
    await t.asOwner(`INSERT INTO core_module_role_catalog (module, role, description, organisation_scoped)
                     VALUES ('sawasawa', 'test_scoped', 'test', true)`);
  });

  it('refuses non-admins', async () => {
    await expect(
      t.asUser(USERS.member.id, `SELECT core_grant_module_role($1, 'sawasawa', 'test_scoped', NULL)`, [USERS.member.id])
    ).rejects.toThrow(/Only admins/);
  });

  it('refuses RePropulse and scorecard roles, which the existing screens still manage', async () => {
    await expect(
      t.asUser(USERS.afyaAdmin.id, `SELECT core_grant_module_role($1, 'scorecard', 'editor', NULL)`, [USERS.member.id])
    ).rejects.toThrow(/existing admin screens/);
  });

  it('requires an organisation for organisation-scoped roles, then grants and audits', async () => {
    await expect(
      t.asUser(USERS.afyaAdmin.id, `SELECT core_grant_module_role($1, 'sawasawa', 'test_scoped', NULL)`, [USERS.member.id])
    ).rejects.toThrow(/specific organisation/);

    const [org] = await t.asOwner<{ id: string }>(`SELECT id FROM core_organisations WHERE name = 'KELIN'`);
    const [grant] = await t.asUser<{ id: string }>(
      USERS.afyaAdmin.id,
      `SELECT core_grant_module_role($1, 'sawasawa', 'test_scoped', $2) AS id`,
      [USERS.member.id, org.id]
    );

    const [check] = await t.asUser<{ inOrg: boolean; elsewhere: boolean }>(
      USERS.member.id,
      `SELECT core_has_module_role('sawasawa', ARRAY['test_scoped'], $1) AS "inOrg",
              core_has_module_role('sawasawa', ARRAY['test_scoped'], gen_random_uuid()) AS elsewhere`,
      [org.id]
    );
    expect(check).toEqual({ inOrg: true, elsewhere: false });

    const audit = await t.asOwner<{ action: string; actor_user_id: string }>(
      `SELECT action, actor_user_id FROM core_audit_log WHERE entity_id = $1`,
      [grant.id]
    );
    expect(audit).toEqual([{ action: 'create', actor_user_id: USERS.afyaAdmin.id }]);
  });

  it('refuses to revoke roles that come from the legacy flags', async () => {
    const [legacy] = await t.asOwner<{ id: string }>(
      `SELECT id FROM core_user_module_roles WHERE user_id = $1 AND role = 'editor' AND revoked_at IS NULL`,
      [USERS.scorecardEditor.id]
    );
    await expect(t.asUser(USERS.afyaAdmin.id, `SELECT core_revoke_module_role($1)`, [legacy.id])).rejects.toThrow(
      /existing admin screens/
    );
  });

  it('lets users read only their own roles', async () => {
    const rows = await t.asUser<{ user_id: string }>(USERS.member.id, `SELECT DISTINCT user_id FROM core_user_module_roles`);
    expect(rows.map((r) => r.user_id)).toEqual([USERS.member.id]);
  });

  it('gives no direct write access to the roles table', async () => {
    await expect(
      t.asUser(USERS.member.id, `INSERT INTO core_user_module_roles (user_id, module, role) VALUES (auth.uid(), 'repropulse', 'admin')`)
    ).rejects.toThrow(/permission denied/);
  });
});

describe('audit log', () => {
  let t: TestDb;
  beforeAll(async () => {
    t = await createTestDb(CORE_MIGRATIONS);
    for (const u of Object.values(USERS)) await seedUser(t, u);
  });

  it('cannot be changed or deleted by anyone, not even the owner', async () => {
    await t.asOwner(`SELECT core_write_audit('repropulse', NULL, 'thing', '1', 'view', NULL)`);
    await expect(t.asOwner(`UPDATE core_audit_log SET action = 'create'`)).rejects.toThrow(/append-only/);
    await expect(t.asOwner(`DELETE FROM core_audit_log`)).rejects.toThrow(/append-only/);
  });

  it('cannot be written directly from the browser', async () => {
    await expect(
      t.asUser(USERS.afyaAdmin.id, `INSERT INTO core_audit_log (module, entity_type, action) VALUES ('x', 'y', 'view')`)
    ).rejects.toThrow(/permission denied/);
    await expect(
      t.asUser(USERS.afyaAdmin.id, `SELECT core_write_audit('repropulse', NULL, 'thing', '1', 'view', NULL)`)
    ).rejects.toThrow(/permission denied/);
  });

  it('is readable by admins only', async () => {
    expect(await t.asUser(USERS.member.id, `SELECT id FROM core_audit_log`)).toEqual([]);
    expect((await t.asUser(USERS.afyaAdmin.id, `SELECT id FROM core_audit_log`)).length).toBeGreaterThan(0);
  });

  it('records exports only for users with a role in the module', async () => {
    await t.asUser(USERS.member.id, `SELECT core_log_export('repropulse', NULL, 'report', '{"format":"pdf"}')`);
    await expect(
      t.asUser(USERS.member.id, `SELECT core_log_export('sawasawa', NULL, 'report', '{}')`)
    ).rejects.toThrow(/No role in module/);
    const [row] = await t.asOwner<{ action: string; actor_user_id: string; changed_fields: unknown }>(
      `SELECT action, actor_user_id, changed_fields FROM core_audit_log WHERE action = 'export'`
    );
    expect(row).toEqual({ action: 'export', actor_user_id: USERS.member.id, changed_fields: { format: 'pdf' } });
  });

  it('records row changes with a diff and redacts restricted columns', async () => {
    await t.db.exec(`
      CREATE TABLE demo_records (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organisation_id uuid, title text, secret text);
      CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON demo_records
        FOR EACH ROW EXECUTE FUNCTION core_audit_row_change('sawasawa');
      INSERT INTO core_redacted_columns VALUES ('demo_records', 'secret');
    `);
    const [rec] = await t.asOwner<{ id: string }>(`INSERT INTO demo_records (title, secret) VALUES ('a', 's1') RETURNING id`);
    await t.asOwner(`UPDATE demo_records SET title = 'b', secret = 's2' WHERE id = $1`, [rec.id]);
    await t.asOwner(`UPDATE demo_records SET title = 'b' WHERE id = $1`, [rec.id]);

    const rows = await t.asOwner<{ action: string; changed_fields: Record<string, unknown> }>(
      `SELECT action, changed_fields FROM core_audit_log WHERE entity_type = 'demo_records' ORDER BY id`
    );
    expect(rows.map((r) => r.action)).toEqual(['create', 'update']); // the no-op update is not logged
    expect(rows[1].changed_fields).toEqual({ title: { from: 'a', to: 'b' }, secret: '[redacted]' });
    expect(JSON.stringify(rows)).not.toContain('s1');
    expect(JSON.stringify(rows)).not.toContain('s2');
  });
});
