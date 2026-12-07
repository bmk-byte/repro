// @vitest-environment node
import { describe, it, expect, beforeAll } from 'vitest';
import { createTestDb, seedUser, type TestDb } from './harness';

const MIGRATION = '20261207090100_restrict_email_recipients.sql';
const MEMBER = '00000000-0000-0000-0000-00000000000a';
const OTHER_MEMBER = '00000000-0000-0000-0000-00000000000b';
const MODERATOR = '00000000-0000-0000-0000-00000000000c';
const ADMIN = '00000000-0000-0000-0000-00000000000d';

describe('email_recipient_allowed', () => {
  let t: TestDb;
  const allowed = async (caller: string, recipient: string) => {
    const [row] = await t.asUser<{ ok: boolean }>(caller, `SELECT email_recipient_allowed($1) AS ok`, [recipient]);
    return row.ok;
  };

  beforeAll(async () => {
    t = await createTestDb([MIGRATION]);
    await seedUser(t, { id: MEMBER, email: 'member@example.org' });
    await seedUser(t, { id: OTHER_MEMBER, email: 'other@example.org' });
    await seedUser(t, { id: MODERATOR, email: 'mod@partner.org', isModerator: true });
    await seedUser(t, { id: ADMIN, email: 'admin@afyanahaki.org', isAdmin: true });
  });

  it('lets anyone email themselves (submission confirmations)', async () => {
    expect(await allowed(MEMBER, 'Member@Example.org ')).toBe(true);
  });

  it('lets anyone alert moderators and admins (new submissions)', async () => {
    expect(await allowed(MEMBER, 'mod@partner.org')).toBe(true);
    expect(await allowed(MEMBER, 'admin@afyanahaki.org')).toBe(true);
  });

  it('lets moderators and admins email registered users (decisions, grants)', async () => {
    expect(await allowed(MODERATOR, 'member@example.org')).toBe(true);
    expect(await allowed(ADMIN, 'other@example.org')).toBe(true);
  });

  it('refuses a member emailing another member', async () => {
    expect(await allowed(MEMBER, 'other@example.org')).toBe(false);
  });

  it('refuses addresses outside the platform, even for staff', async () => {
    expect(await allowed(MEMBER, 'victim@elsewhere.example')).toBe(false);
    expect(await allowed(ADMIN, 'victim@elsewhere.example')).toBe(false);
  });

  it('is not callable without signing in', async () => {
    await expect(t.asAnon(`SELECT email_recipient_allowed('mod@partner.org')`)).rejects.toThrow(/permission denied/);
  });
});
