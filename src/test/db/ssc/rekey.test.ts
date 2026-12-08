// @vitest-environment node
import { describe, it, expect, beforeAll } from 'vitest';
import { HARDENING_MIGRATIONS } from '../harness';
import { createSscWorld, USERS, type SscWorld } from './fixtures';

/** Survivor key rotation: the database side (20261209090300_ssc_survivor_rekey.sql). */
describe('survivor re-encryption (database)', () => {
  let w: SscWorld;
  const seed = (p: string, name: string, contact: string | null) =>
    w.t.asOwner(`INSERT INTO ssc_private.survivors (pseudonym_id, organisation_id, name_enc, contact_enc) VALUES ($1, $2, $3, $4)`,
      [p, w.orgA, name, contact]);

  beforeAll(async () => {
    w = await createSscWorld(HARDENING_MIGRATIONS);
    await seed('SV-RK000001', 'v1:aa:bb', 'v1:cc:dd');
    await seed('SV-RK000002', 'v1:ee:ff', null);
    await seed('SV-RK000003', 'v2:gg:hh', 'v2:ii:jj');
    await seed('SV-RK000004', 'v2:kk:ll', 'v1:mm:nn');
  });

  it('accepts ciphertexts of any key version, and still refuses anything else', async () => {
    await seed('SV-RK000005', 'v12:a:b', null);
    await expect(seed('SV-RK000006', 'plain name', null)).rejects.toThrow(/survivors_name_enc_check/);
    await expect(seed('SV-RK000007', 'v1:a:b', 'v0:x:y')).rejects.toThrow(/survivors_contact_enc_check/);
    await w.t.asOwner(`DELETE FROM ssc_private.survivors WHERE pseudonym_id = 'SV-RK000005'`);
  });

  it('lets only platform admins start a rotation, and audits it', async () => {
    for (const user of [USERS.coordinator.id, USERS.supervisorA.id, USERS.sscA.id, USERS.meOfficer.id]) {
      await expect(w.t.asUser(user, `SELECT ssc_authorise_rekey('v2')`)).rejects.toThrow(/Only platform admins/);
      await expect(w.t.asUser(user, `SELECT ssc_record_rekey('v2', 1, 0, 0)`)).rejects.toThrow(/Only platform admins/);
    }
    await expect(w.t.asUser(USERS.admin.id, `SELECT ssc_authorise_rekey('2')`)).rejects.toThrow(/Invalid key version/);
    await w.t.asUser(USERS.admin.id, `SELECT ssc_authorise_rekey('v2')`);
    await w.t.asUser(USERS.admin.id, `SELECT ssc_record_rekey('v2', 3, 0, 0)`);
    const audit = await w.t.asOwner<{ actor_user_id: string; changed_fields: Record<string, unknown> }>(
      `SELECT actor_user_id, changed_fields FROM core_audit_log WHERE entity_type = 'ssc_key_rotation' ORDER BY id`);
    expect(audit.map((a) => a.changed_fields.step)).toEqual(['started', 'batch']);
    expect(audit.every((a) => a.actor_user_id === USERS.admin.id)).toBe(true);
  });

  it('gives the service role, and nobody else, the records to rewrite, page by page', async () => {
    const fetch = (after: string | null, limit: number) =>
      w.t.asService<{ pseudonym_id: string }>(`SELECT pseudonym_id FROM ssc_rekey_fetch('v2', $1, $2)`, [after, limit]);
    expect((await fetch(null, 50)).map((r) => r.pseudonym_id)).toEqual(['SV-RK000001', 'SV-RK000002', 'SV-RK000004']);
    expect((await fetch('SV-RK000001', 1)).map((r) => r.pseudonym_id)).toEqual(['SV-RK000002']);
    for (const sql of [`SELECT * FROM ssc_rekey_fetch('v2', NULL, 10)`, `SELECT * FROM ssc_survivor_key_versions()`,
      `SELECT ssc_rekey_survivor('SV-RK000001', 'v1:aa:bb', 'v1:cc:dd', 'v2:x:y', 'v2:z:w')`]) {
      await expect(w.t.asUser(USERS.admin.id, sql)).rejects.toThrow(/permission denied/);
    }
  });

  it('swaps only a record that is unchanged since it was read', async () => {
    const swap = (oldName: string, oldContact: string | null, newName: string, newContact: string | null) =>
      w.t.asService<{ ok: boolean }>(`SELECT ssc_rekey_survivor('SV-RK000001', $1, $2, $3, $4) AS ok`, [oldName, oldContact, newName, newContact]);
    expect((await swap('v1:stale:x', 'v1:cc:dd', 'v2:1:1', 'v2:2:2'))[0].ok).toBe(false);
    await expect(swap('v1:aa:bb', 'v1:cc:dd', 'v2:1:1', null)).rejects.toThrow(/add or remove a contact/);
    expect((await swap('v1:aa:bb', 'v1:cc:dd', 'v2:1:1', 'v2:2:2'))[0].ok).toBe(true);
    const versions = await w.t.asService<{ version: string; fields: string }>(`SELECT version, fields::text FROM ssc_survivor_key_versions()`);
    expect(Object.fromEntries(versions.map((v) => [v.version, Number(v.fields)]))).toEqual({ v1: 2, v2: 5 });
  });
});
