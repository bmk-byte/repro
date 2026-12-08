// Survivor identity requests (Edge Function `ssc-survivor`), without Deno.
//
//   { action: 'create', organisationId, name, contact? }  -> { pseudonym }
//   { action: 'read', caseId }                              -> { pseudonym, name, contact }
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
// Tested by src/test/sscSurvivor.test.ts.

import { decryptField, encryptField } from './fieldCrypto.ts';

export interface SurvivorPorts {
  /** As the caller: ssc_authorise_survivor_create. Throws AccessDenied if refused. */
  authoriseCreate(organisationId: string): Promise<string>;
  /** As the caller: ssc_authorise_survivor_read. Throws AccessDenied if refused. */
  authoriseRead(caseId: string): Promise<string>;
  /** Service role: ssc_store_survivor. */
  store(pseudonym: string, issuedTo: string, nameEnc: string, contactEnc: string | null): Promise<void>;
  /** Service role: ssc_load_survivor. */
  load(pseudonym: string): Promise<{ name_enc: string; contact_enc: string | null } | null>;
}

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
  key: CryptoKey,
  ports: SurvivorPorts
): Promise<Record<string, string | null>> {
  if (!body || typeof body !== 'object') throw new SurvivorRequestError('Invalid request', 400);
  const b = body as Record<string, unknown>;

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

  throw new SurvivorRequestError('Unknown action', 400);
}
