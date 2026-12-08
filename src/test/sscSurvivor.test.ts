// @vitest-environment node
import { describe, it, expect, vi } from 'vitest';
import { decryptField, encryptField, importFieldKey, importFieldKeyRing, isOldVersion, FieldCryptoError } from '../../supabase/functions/_shared/ssc/fieldCrypto.ts';
import { handleSurvivorRequest, SurvivorRequestError, type RekeyPorts, type RekeyRow, type SurvivorPorts } from '../../supabase/functions/_shared/ssc/survivor.ts';

const keyB64 = (fill: number) => Buffer.alloc(32, fill).toString('base64');

describe('survivor field encryption', () => {
  it('round-trips, never stores plaintext and uses a fresh IV each time', async () => {
    const key = await importFieldKey(keyB64(7));
    const a = await encryptField(key, 'Jane Akello', 'SV-ABCDEFGH');
    const b = await encryptField(key, 'Jane Akello', 'SV-ABCDEFGH');
    expect(a).toMatch(/^v1:[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+$/);
    expect(a).not.toContain('Jane');
    expect(a).not.toBe(b);
    expect(await decryptField(key, a, 'SV-ABCDEFGH')).toBe('Jane Akello');
  });

  it('refuses a ciphertext moved to another survivor, a wrong key or tampering', async () => {
    const key = await importFieldKey(keyB64(7));
    const stored = await encryptField(key, '0772 000000', 'SV-ABCDEFGH');
    await expect(decryptField(key, stored, 'SV-ZZZZZZZZ')).rejects.toBeInstanceOf(FieldCryptoError);
    await expect(decryptField(await importFieldKey(keyB64(8)), stored, 'SV-ABCDEFGH')).rejects.toBeInstanceOf(FieldCryptoError);
    const [v, iv, ct] = stored.split(':');
    const flipped = `${v}:${iv}:${ct.startsWith('A') ? 'B' : 'A'}${ct.slice(1)}`;
    await expect(decryptField(key, flipped, 'SV-ABCDEFGH')).rejects.toBeInstanceOf(FieldCryptoError);
    await expect(decryptField(key, 'v2:x:y', 'SV-ABCDEFGH')).rejects.toThrow(/format/);
  });

  it('rotates: new values use the current key, values from before stay readable', async () => {
    const before = await importFieldKeyRing((n) => ({ SSC_FIELD_KEY: keyB64(1) } as Record<string, string>)[n]);
    expect(before.current).toBe('v1');
    const old = await encryptField(before, 'Jane Akello', 'SV-ABCDEFGH');
    expect(old.startsWith('v1:')).toBe(true);

    const during = await importFieldKeyRing((n) => ({
      SSC_FIELD_KEY: keyB64(2), SSC_FIELD_KEY_VERSION: 'v2', SSC_FIELD_KEY_PREVIOUS: keyB64(1), SSC_FIELD_KEY_PREVIOUS_VERSION: 'v1',
    } as Record<string, string>)[n]);
    const fresh = await encryptField(during, 'Jane Akello', 'SV-ABCDEFGH');
    expect(fresh.startsWith('v2:')).toBe(true);
    expect(await decryptField(during, old, 'SV-ABCDEFGH')).toBe('Jane Akello');
    expect(await decryptField(during, fresh, 'SV-ABCDEFGH')).toBe('Jane Akello');
    expect(isOldVersion(during, old)).toBe(true);
    expect(isOldVersion(during, fresh)).toBe(false);

    // Once the previous key is removed, anything not re-encrypted is unreadable.
    const after = await importFieldKeyRing((n) => ({ SSC_FIELD_KEY: keyB64(2), SSC_FIELD_KEY_VERSION: 'v2' } as Record<string, string>)[n]);
    await expect(decryptField(after, old, 'SV-ABCDEFGH')).rejects.toThrow(/key version/);
  });

  it('refuses a muddled rotation configuration', async () => {
    const ring = (vars: Record<string, string>) => importFieldKeyRing((n) => vars[n]);
    await expect(ring({ SSC_FIELD_KEY: keyB64(1), SSC_FIELD_KEY_VERSION: 'two' })).rejects.toThrow(/look like v1/);
    await expect(ring({ SSC_FIELD_KEY: keyB64(2), SSC_FIELD_KEY_VERSION: 'v2', SSC_FIELD_KEY_PREVIOUS: keyB64(1) })).rejects.toThrow(/PREVIOUS_VERSION/);
    await expect(ring({ SSC_FIELD_KEY: keyB64(2), SSC_FIELD_KEY_VERSION: 'v2', SSC_FIELD_KEY_PREVIOUS: keyB64(1), SSC_FIELD_KEY_PREVIOUS_VERSION: 'v2' })).rejects.toThrow(/differ/);
  });

  it('refuses a missing or short key', async () => {
    await expect(importFieldKey(undefined)).rejects.toThrow(/not configured/);
    await expect(importFieldKey(Buffer.alloc(16).toString('base64'))).rejects.toThrow(/32 bytes/);
  });
});

describe('survivor requests', () => {
  const ORG = '11111111-1111-4111-8111-111111111111';
  const CASE = '22222222-2222-4222-8222-222222222222';

  function fakePorts(opts: { allowCreate?: boolean; allowRead?: boolean } = {}) {
    const store = new Map<string, { name_enc: string; contact_enc: string | null; issuedTo: string }>();
    const calls: string[] = [];
    const ports: SurvivorPorts = {
      authoriseCreate: vi.fn(async () => {
        calls.push('authoriseCreate');
        if (opts.allowCreate === false) throw new SurvivorRequestError('Not allowed', 403);
        return 'SV-NEW00001';
      }),
      authoriseRead: vi.fn(async () => {
        calls.push('authoriseRead');
        if (opts.allowRead === false) throw new SurvivorRequestError('Not allowed', 403);
        return 'SV-NEW00001';
      }),
      store: vi.fn(async (p, issuedTo, name_enc, contact_enc) => {
        calls.push('store');
        store.set(p, { name_enc, contact_enc, issuedTo });
      }),
      load: vi.fn(async (p) => {
        calls.push('load');
        return store.get(p) ?? null;
      }),
    };
    return { ports, store, calls };
  }

  it('creates: authorises as the caller first, then stores only ciphertext', async () => {
    const key = await importFieldKey(keyB64(1));
    const { ports, store, calls } = fakePorts();
    const out = await handleSurvivorRequest({ action: 'create', organisationId: ORG, name: '  Jane Akello ', contact: '0772 000000' }, 'user-1', key, ports);
    expect(out).toEqual({ pseudonym: 'SV-NEW00001' });
    expect(calls).toEqual(['authoriseCreate', 'store']);
    const row = store.get('SV-NEW00001')!;
    expect(row.issuedTo).toBe('user-1');
    expect(JSON.stringify(row)).not.toMatch(/Jane|0772/);

    const read = await handleSurvivorRequest({ action: 'read', caseId: CASE }, 'user-1', key, ports);
    expect(read).toEqual({ pseudonym: 'SV-NEW00001', name: 'Jane Akello', contact: '0772 000000' });
  });

  it('never touches the service role when the caller is refused', async () => {
    const key = await importFieldKey(keyB64(1));
    const refusedCreate = fakePorts({ allowCreate: false });
    await expect(
      handleSurvivorRequest({ action: 'create', organisationId: ORG, name: 'X' }, 'u', key, refusedCreate.ports)
    ).rejects.toMatchObject({ status: 403 });
    expect(refusedCreate.calls).toEqual(['authoriseCreate']);

    const refusedRead = fakePorts({ allowRead: false });
    await expect(handleSurvivorRequest({ action: 'read', caseId: CASE }, 'u', key, refusedRead.ports)).rejects.toMatchObject({ status: 403 });
    expect(refusedRead.calls).toEqual(['authoriseRead']);
  });

  it('validates input before doing anything', async () => {
    const key = await importFieldKey(keyB64(1));
    for (const body of [
      null, {}, { action: 'drop' },
      { action: 'create', organisationId: 'not-a-uuid', name: 'X' },
      { action: 'create', organisationId: ORG },
      { action: 'create', organisationId: ORG, name: 'x'.repeat(201) },
      { action: 'create', organisationId: ORG, name: 42 },
      { action: 'read', caseId: "1' OR '1'='1" },
    ]) {
      const { ports, calls } = fakePorts();
      await expect(handleSurvivorRequest(body, 'u', key, ports)).rejects.toMatchObject({ status: 400 });
      expect(calls).toEqual([]);
    }
  });

  it('stops a caller over the hourly limit before any check or decryption', async () => {
    const key = await importFieldKey(keyB64(1));
    const { ports, calls } = fakePorts();
    const used: Record<string, number> = {};
    ports.withinLimit = vi.fn(async (action: 'create' | 'read', caller: string) => {
      const k = `${action}:${caller}`;
      used[k] = (used[k] ?? 0) + 1;
      return used[k] <= 2;
    });
    const read = { action: 'read', caseId: CASE };
    await handleSurvivorRequest({ action: 'create', organisationId: ORG, name: 'Jane' }, 'u1', key, ports);
    await handleSurvivorRequest(read, 'u1', key, ports);
    await handleSurvivorRequest(read, 'u1', key, ports);
    calls.length = 0;
    await expect(handleSurvivorRequest(read, 'u1', key, ports)).rejects.toMatchObject({ status: 429 });
    expect(calls).toEqual([]);
    // Another user, and the other action, have their own allowance.
    await expect(handleSurvivorRequest(read, 'u2', key, ports)).resolves.toMatchObject({ name: 'Jane' });
    expect(ports.withinLimit).toHaveBeenCalledWith('create', 'u1');
  });
});

describe('survivor re-encryption (key rotation)', () => {
  const ring = (vars: Record<string, string>) => importFieldKeyRing((n) => vars[n]);
  const v1Only = () => ring({ SSC_FIELD_KEY: keyB64(1) });
  const rotating = () => ring({ SSC_FIELD_KEY: keyB64(2), SSC_FIELD_KEY_VERSION: 'v2', SSC_FIELD_KEY_PREVIOUS: keyB64(1), SSC_FIELD_KEY_PREVIOUS_VERSION: 'v1' });
  const base: SurvivorPorts = {
    authoriseCreate: vi.fn(), authoriseRead: vi.fn(), store: vi.fn(), load: vi.fn(),
  };

  /** An in-memory survivor store behind fake rekey ports. */
  function fakeRekey(rows: RekeyRow[], opts: { allow?: boolean; changedBehind?: string[] } = {}) {
    const db = new Map(rows.map((r) => [r.pseudonym_id, { ...r }]));
    const recorded: unknown[][] = [];
    const rekey: RekeyPorts = {
      authorise: vi.fn(async () => { if (opts.allow === false) throw new SurvivorRequestError('Only platform admins', 403); }),
      fetch: vi.fn(async (version, after, limit) => [...db.values()]
        .filter((r) => (!after || r.pseudonym_id > after)
          && (!r.name_enc.startsWith(`${version}:`) || (r.contact_enc !== null && !r.contact_enc.startsWith(`${version}:`))))
        .sort((a, b) => a.pseudonym_id.localeCompare(b.pseudonym_id)).slice(0, limit).map((r) => ({ ...r }))),
      swap: vi.fn(async (row, name_enc, contact_enc) => {
        if (opts.changedBehind?.includes(row.pseudonym_id)) return false;
        const cur = db.get(row.pseudonym_id)!;
        if (cur.name_enc !== row.name_enc || cur.contact_enc !== row.contact_enc) return false;
        db.set(row.pseudonym_id, { ...cur, name_enc, contact_enc });
        return true;
      }),
      remaining: vi.fn(async (version) => [...db.values()].reduce((n, r) =>
        n + (r.name_enc.startsWith(`${version}:`) ? 0 : 1) + (r.contact_enc && !r.contact_enc.startsWith(`${version}:`) ? 1 : 0), 0)),
      record: vi.fn(async (...args) => { recorded.push(args); }),
    };
    return { db, rekey, recorded };
  }

  it('rewrites old-key fields under the current key, keeps them readable and returns no plaintext', async () => {
    const old = await v1Only();
    const rows: RekeyRow[] = [
      { pseudonym_id: 'SV-A0000001', name_enc: await encryptField(old, 'Jane Akello', 'SV-A0000001'), contact_enc: await encryptField(old, '0772 000001', 'SV-A0000001') },
      { pseudonym_id: 'SV-A0000002', name_enc: await encryptField(old, 'Grace Auma', 'SV-A0000002'), contact_enc: null },
    ];
    const key = await rotating();
    const { db, rekey, recorded } = fakeRekey(rows);
    const out = await handleSurvivorRequest({ action: 'rekey' }, 'admin', key, { ...base, rekey });
    expect(out).toEqual({ version: 'v2', rekeyed: 2, failed: 0, changed: 0, remaining: 0 });
    expect(JSON.stringify(out)).not.toMatch(/Jane|Grace|0772/);
    expect(rekey.authorise).toHaveBeenCalledWith('v2');
    expect(recorded).toEqual([['v2', 2, 0, 0]]);
    const a = db.get('SV-A0000001')!;
    expect(a.name_enc.startsWith('v2:')).toBe(true);
    expect(a.contact_enc!.startsWith('v2:')).toBe(true);
    expect(db.get('SV-A0000002')!.contact_enc).toBeNull();
    // Readable with the new key alone, so the previous key can be retired.
    const after = await ring({ SSC_FIELD_KEY: keyB64(2), SSC_FIELD_KEY_VERSION: 'v2' });
    expect(await decryptField(after, a.name_enc, 'SV-A0000001')).toBe('Jane Akello');
    expect(await decryptField(after, a.contact_enc!, 'SV-A0000001')).toBe('0772 000001');
  });

  it('counts unreadable and concurrently changed records without stopping', async () => {
    const old = await v1Only();
    const lost = await ring({ SSC_FIELD_KEY: keyB64(9), SSC_FIELD_KEY_VERSION: 'v7' });
    const rows: RekeyRow[] = [
      { pseudonym_id: 'SV-B0000001', name_enc: await encryptField(lost, 'X', 'SV-B0000001'), contact_enc: null },
      { pseudonym_id: 'SV-B0000002', name_enc: await encryptField(old, 'Y', 'SV-B0000002'), contact_enc: null },
      { pseudonym_id: 'SV-B0000003', name_enc: await encryptField(old, 'Z', 'SV-B0000003'), contact_enc: null },
    ];
    const { rekey } = fakeRekey(rows, { changedBehind: ['SV-B0000002'] });
    const out = await handleSurvivorRequest({ action: 'rekey' }, 'admin', await rotating(), { ...base, rekey });
    expect(out).toMatchObject({ rekeyed: 1, failed: 1, changed: 1, remaining: 2 });
  });

  it('refuses before touching any record when the caller may not rotate, or rotation is not offered', async () => {
    const { rekey } = fakeRekey([{ pseudonym_id: 'SV-C0000001', name_enc: 'v1:a:b', contact_enc: null }], { allow: false });
    await expect(handleSurvivorRequest({ action: 'rekey' }, 'u', await rotating(), { ...base, rekey }))
      .rejects.toMatchObject({ status: 403 });
    expect(rekey.fetch).not.toHaveBeenCalled();
    expect(rekey.swap).not.toHaveBeenCalled();
    await expect(handleSurvivorRequest({ action: 'rekey' }, 'u', await rotating(), base)).rejects.toMatchObject({ status: 400 });
  });
});
