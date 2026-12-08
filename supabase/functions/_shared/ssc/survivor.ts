// Survivor identity requests (Edge Function `ssc-survivor`), without Deno.
//
//   { action: 'create', organisationId, name, contact? }  -> { pseudonym }
//   { action: 'read', caseId }                              -> { pseudonym, name, contact }
//   { action: 'rekey' }                                     -> { version, rekeyed, failed, changed, remaining }
//
// The order matters and is the point of this module:
//   create: ask the database, AS THE CALLER, for a pseudonym (it checks the
//           caller is an SSC or supervisor of that organisation and audits),
//           then encrypt, then store with the service role under that
//           pseudonym (the database only accepts it from the same caller,
//           within 10 minutes).
//   read:   ask the database, AS THE CALLER, to authorise the read (handling
//           SSC or the organisation's supervisor only; the 'view' audit entry
//           is written before anything is returned), then load the
//           ciphertext with the service role, then decrypt.
// The service role is never used before the caller's own check has passed.
// Before either, the caller's hourly allowance is checked (withinLimit), so
// one account cannot be used to pull survivor details in bulk.
//   rekey:  after a key rotation, rewrites records still on an older key
//           with the current one. AS THE CALLER first (platform admins only,
//           audited), then service role, a bounded batch per call. Names
//           stay inside the function: the answer holds counts only. Each
//           record is swapped only if unchanged since it was read.
// Tested by src/test/sscSurvivor.test.ts.

import { currentVersion, decryptField, encryptField, FieldCryptoError, isOldVersion, type FieldKey } from './fieldCrypto.ts';

export interface SurvivorPorts {
  /** As the caller: ssc_authorise_survivor_create. Throws AccessDenied if refused. */
  authoriseCreate(organisationId: string): Promise<string>;
  /** As the caller: ssc_authorise_survivor_read. Throws AccessDenied if refused. */
  authoriseRead(caseId: string): Promise<string>;
  /** Service role: ssc_store_survivor. */
  store(pseudonym: string, issuedTo: string, nameEnc: string, contactEnc: string | null): Promise<void>;
  /** Service role: ssc_load_survivor. */
  load(pseudonym: string): Promise<{ name_enc: string; contact_enc: string | null } | null>;
  /** False once the caller has used up this hour's allowance for the action. */
  withinLimit?(action: 'create' | 'read', callerId: string): Promise<boolean>;
  /** Key rotation; absent where the function does not offer it. */
  rekey?: RekeyPorts;
}

export interface RekeyRow { pseudonym_id: string; name_enc: string; contact_enc: string | null }

export interface RekeyPorts {
  /** As the caller: ssc_authorise_rekey. Throws if refused. */
  authorise(version: string): Promise<void>;
  /** Service role: ssc_rekey_fetch. */
  fetch(version: string, after: string | null, limit: number): Promise<RekeyRow[]>;
  /** Service role: ssc_rekey_survivor; false if the record changed meanwhile. */
  swap(row: RekeyRow, nameEnc: string, contactEnc: string | null): Promise<boolean>;
  /** Service role: fields not yet on `version`. */
  remaining(version: string): Promise<number>;
  /** As the caller: ssc_record_rekey. */
  record(version: string, rekeyed: number, failed: number, remaining: number): Promise<void>;
}

/** Records re-encrypted per call, so one call stays well inside the function's time limit. */
export const REKEY_BATCH = 200;
const REKEY_PAGE = 50;

async function rekeyBatch(key: FieldKey, ports: RekeyPorts) {
  const version = currentVersion(key);
  await ports.authorise(version);
  let after: string | null = null;
  let rekeyed = 0;
  let failed = 0;
  let changed = 0;
  let seen = 0;
  while (seen < REKEY_BATCH) {
    const rows = await ports.fetch(version, after, Math.min(REKEY_PAGE, REKEY_BATCH - seen));
    if (rows.length === 0) break;
    for (const row of rows) {
      after = row.pseudonym_id;
      seen++;
      try {
        const reencrypt = async (stored: string) =>
          isOldVersion(key, stored) ? encryptField(key, await decryptField(key, stored, row.pseudonym_id), row.pseudonym_id) : stored;
        const nameEnc = await reencrypt(row.name_enc);
        const contactEnc = row.contact_enc === null ? null : await reencrypt(row.contact_enc);
        if (await ports.swap(row, nameEnc, contactEnc)) rekeyed++;
        else changed++;
      } catch (err) {
        // No key for its version, or damaged: left as it is and counted.
        if (err instanceof FieldCryptoError) failed++;
        else throw err;
      }
    }
  }
  const remaining = await ports.remaining(version);
  await ports.record(version, rekeyed, failed, remaining);
  return { version, rekeyed, failed, changed, remaining };
}

/** Hourly allowance per user. Far above field use; low enough to stop bulk reads. */
export const SURVIVOR_LIMITS = { create: 30, read: 60 } as const;

export class SurvivorRequestError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function text(value: unknown, field: string, max: number, required: boolean): string | null {
  if (value === undefined || value === null || (typeof value === 'string' && value.trim() === '')) {
    if (required) throw new SurvivorRequestError(`${field} is required`, 400);
    return null;
  }
  if (typeof value !== 'string') throw new SurvivorRequestError(`${field} is invalid`, 400);
  const trimmed = value.trim();
  if (trimmed.length > max) throw new SurvivorRequestError(`${field} is too long`, 400);
  return trimmed;
}

export async function handleSurvivorRequest(
  body: unknown,
  callerId: string,
  key: FieldKey,
  ports: SurvivorPorts
): Promise<Record<string, string | number | null>> {
  if (!body || typeof body !== 'object') throw new SurvivorRequestError('Invalid request', 400);
  const b = body as Record<string, unknown>;
  if ((b.action === 'create' || b.action === 'read') && ports.withinLimit
      && !(await ports.withinLimit(b.action, callerId))) {
    throw new SurvivorRequestError('Too many requests. Try again later.', 429);
  }

  if (b.action === 'create') {
    const organisationId = text(b.organisationId, 'organisationId', 36, true)!;
    if (!UUID.test(organisationId)) throw new SurvivorRequestError('organisationId is invalid', 400);
    const name = text(b.name, 'name', 200, true)!;
    const contact = text(b.contact, 'contact', 200, false);

    const pseudonym = await ports.authoriseCreate(organisationId);
    const nameEnc = await encryptField(key, name, pseudonym);
    const contactEnc = contact === null ? null : await encryptField(key, contact, pseudonym);
    await ports.store(pseudonym, callerId, nameEnc, contactEnc);
    return { pseudonym };
  }

  if (b.action === 'read') {
    const caseId = text(b.caseId, 'caseId', 36, true)!;
    if (!UUID.test(caseId)) throw new SurvivorRequestError('caseId is invalid', 400);
    const pseudonym = await ports.authoriseRead(caseId);
    const row = await ports.load(pseudonym);
    if (!row) throw new SurvivorRequestError('Not found', 404);
    return {
      pseudonym,
      name: await decryptField(key, row.name_enc, pseudonym),
      contact: row.contact_enc ? await decryptField(key, row.contact_enc, pseudonym) : null,
    };
  }

  if (b.action === 'rekey') {
    if (!ports.rekey) throw new SurvivorRequestError('Unknown action', 400);
    return rekeyBatch(key, ports.rekey);
  }

  throw new SurvivorRequestError('Unknown action', 400);
}
