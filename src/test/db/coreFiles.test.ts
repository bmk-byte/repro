// @vitest-environment node
import { describe, it, expect, beforeAll } from 'vitest';
import { createTestDb, seedUser, CORE_MIGRATIONS, type TestDb } from './harness';

const id = (n: number) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;

const USERS = {
  member: { id: id(1), email: 'member@example.org' },
  afyaModerator: { id: id(2), email: 'mod@afyanahaki.org', isModerator: true },
  cehurdModerator: { id: id(3), email: 'lead@cehurd.org', isModerator: true, organization: 'CENTER FOR HEALTH, HUMAN RIGHTS AND DEVELOPMENT (CEHURD)' },
  scorecardEditor: { id: id(4), email: 'editor@afyanahaki.org', isScorecardEditor: true },
};

const PDF = 'application/pdf';

async function orgId(t: TestDb, name: string): Promise<string> {
  const [row] = await t.asOwner<{ id: string }>(`SELECT core_find_organisation($1) AS id`, [name]);
  return row.id;
}

async function attach(t: TestDb, userId: string, f: {
  module: string; org: string | null; entityType: string; entityId: string; path: string; mime?: string; size?: number;
}) {
  const [row] = await t.asUser<{ id: string }>(
    userId,
    `INSERT INTO core_files (module, organisation_id, entity_type, entity_id, file_name, mime_type, size, storage_path)
     VALUES ($1, $2, $3, $4, 'evidence.pdf', $5, $6, $7) RETURNING id`,
    [f.module, f.org, f.entityType, f.entityId, f.mime ?? PDF, f.size ?? 1000, f.path]
  );
  return row.id;
}

describe('core files', () => {
  let t: TestDb;
  let cehurd: string;
  let otherOrg: string;

  beforeAll(async () => {
    t = await createTestDb(CORE_MIGRATIONS);
    for (const u of Object.values(USERS)) await seedUser(t, u);
    cehurd = await orgId(t, 'CEHURD');
    const [other] = await t.asOwner<{ id: string }>(`SELECT id FROM core_organisations WHERE id <> $1 LIMIT 1`, [cehurd]);
    otherOrg = other.id;
  });

  it('creates three private module buckets and leaves existing buckets alone', async () => {
    const rows = await t.asOwner<{ id: string; public: boolean }>(
      `SELECT id, public FROM storage.buckets WHERE id LIKE '%-files' ORDER BY id`
    );
    expect(rows).toEqual([
      { id: 'repropulse-files', public: false },
      { id: 'scorecard-files', public: false },
      { id: 'ssc-files', public: false },
    ]);
  });

  it('lets staff attach to records of their organisation, at a path shaped by the record', async () => {
    const path = `${cehurd}/case/c1/${id(100)}.pdf`;
    await attach(t, USERS.cehurdModerator.id, { module: 'repropulse', org: cehurd, entityType: 'case', entityId: 'c1', path });
    const rows = await t.asUser(USERS.cehurdModerator.id, `SELECT status FROM core_files WHERE storage_path = $1`, [path]);
    expect(rows).toEqual([{ status: 'pending' }]);
  });

  it('refuses a partner moderator attaching to another organisation', async () => {
    await expect(
      attach(t, USERS.cehurdModerator.id, { module: 'repropulse', org: otherOrg, entityType: 'case', entityId: 'c2', path: `${otherOrg}/case/c2/x.pdf` })
    ).rejects.toThrow(/row-level security/);
  });

  it('refuses plain members, who hold only the repropulse member role', async () => {
    await expect(
      attach(t, USERS.member.id, { module: 'repropulse', org: cehurd, entityType: 'case', entityId: 'c3', path: `${cehurd}/case/c3/x.pdf` })
    ).rejects.toThrow(/row-level security/);
  });

  it('refuses Sawa Sawa files until that module defines its own rules', async () => {
    await expect(
      attach(t, USERS.afyaModerator.id, { module: 'sawasawa', org: cehurd, entityType: 'case', entityId: 'c4', path: `${cehurd}/case/c4/x.pdf` })
    ).rejects.toThrow(/row-level security/);
  });

  it('refuses a path that does not match the record', async () => {
    await expect(
      attach(t, USERS.afyaModerator.id, { module: 'repropulse', org: cehurd, entityType: 'case', entityId: 'c5', path: `${otherOrg}/case/c5/x.pdf` })
    ).rejects.toThrow(/row-level security/);
  });

  it('refuses disallowed file types and oversized files', async () => {
    await expect(
      attach(t, USERS.afyaModerator.id, { module: 'repropulse', org: cehurd, entityType: 'case', entityId: 'c6', path: `${cehurd}/case/c6/x.exe`, mime: 'application/x-msdownload' })
    ).rejects.toThrow(/row-level security/);
    await expect(
      attach(t, USERS.afyaModerator.id, { module: 'repropulse', org: cehurd, entityType: 'case', entityId: 'c6', path: `${cehurd}/case/c6/big.pdf`, size: 50 * 1024 * 1024 })
    ).rejects.toThrow(/row-level security/);
  });

  it('only lets the uploader upload the object, and only while the row is pending', async () => {
    const path = `${cehurd}/case/c7/${id(101)}.pdf`;
    await attach(t, USERS.cehurdModerator.id, { module: 'repropulse', org: cehurd, entityType: 'case', entityId: 'c7', path });

    // Another staff member cannot put an object at that path.
    await expect(
      t.asUser(USERS.afyaModerator.id, `INSERT INTO storage.objects (bucket_id, name) VALUES ('repropulse-files', $1)`, [path])
    ).rejects.toThrow(/row-level security/);
    // Nor in the wrong bucket.
    await expect(
      t.asUser(USERS.cehurdModerator.id, `INSERT INTO storage.objects (bucket_id, name) VALUES ('ssc-files', $1)`, [path])
    ).rejects.toThrow(/row-level security/);

    await t.asUser(USERS.cehurdModerator.id, `INSERT INTO storage.objects (bucket_id, name) VALUES ('repropulse-files', $1)`, [path]);
    await t.asUser(USERS.cehurdModerator.id, `UPDATE core_files SET status = 'ready' WHERE storage_path = $1`, [path]);

    // Once ready, no new object can be written at that path.
    await expect(
      t.asUser(USERS.cehurdModerator.id, `INSERT INTO storage.objects (bucket_id, name) VALUES ('repropulse-files', $1)`, [path])
    ).rejects.toThrow(/row-level security/);
  });

  it('only shows objects to people allowed to see the record (so no signed URL can be made for anyone else)', async () => {
    const path = `${cehurd}/case/c8/${id(102)}.pdf`;
    await attach(t, USERS.cehurdModerator.id, { module: 'repropulse', org: cehurd, entityType: 'case', entityId: 'c8', path });
    await t.asUser(USERS.cehurdModerator.id, `INSERT INTO storage.objects (bucket_id, name) VALUES ('repropulse-files', $1)`, [path]);

    const visible = async (userId: string) =>
      (await t.asUser(userId, `SELECT 1 FROM storage.objects WHERE name = $1`, [path])).length;

    expect(await visible(USERS.cehurdModerator.id)).toBe(1); // uploader, same org
    expect(await visible(USERS.afyaModerator.id)).toBe(1); // all-organisation moderator
    expect(await visible(USERS.member.id)).toBe(0);
    expect(await visible(USERS.scorecardEditor.id)).toBe(0); // other module
  });

  it('does not let users change file details or delete files', async () => {
    const path = `${cehurd}/case/c9/${id(103)}.pdf`;
    await attach(t, USERS.cehurdModerator.id, { module: 'repropulse', org: cehurd, entityType: 'case', entityId: 'c9', path });
    await expect(
      t.asUser(USERS.cehurdModerator.id, `UPDATE core_files SET storage_path = 'elsewhere' WHERE storage_path = $1`, [path])
    ).rejects.toThrow(/permission denied/);
    await expect(
      t.asUser(USERS.cehurdModerator.id, `DELETE FROM core_files WHERE storage_path = $1`, [path])
    ).rejects.toThrow(/permission denied/);
  });

  it('records attachments in the audit log under the file’s own module', async () => {
    const rows = await t.asOwner<{ module: string; action: string }>(
      `SELECT module, action FROM core_audit_log WHERE entity_type = 'core_files' ORDER BY at`
    );
    expect(rows.length).toBeGreaterThan(0);
    expect(new Set(rows.map((r) => r.module))).toEqual(new Set(['repropulse']));
  });
});
