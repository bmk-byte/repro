// Survivor identity: the only way to write or read a survivor's name and
// contact (brief §2.3). See _shared/ssc/survivor.ts for the order of checks.
//
// Secrets: SSC_FIELD_KEY (32 random bytes, base64), plus the usual
// SUPABASE_URL, SUPABASE_ANON_KEY and SUPABASE_SERVICE_ROLE_KEY. Generate the
// key once and keep a copy offline: without it the stored names cannot be
// read back.
//   openssl rand -base64 32
//   npx --yes supabase@2 secrets set SSC_FIELD_KEY=<key> --project-ref <ref>
//   npx --yes supabase@2 functions deploy ssc-survivor --project-ref <ref> --use-api
//
// Responses are never cached, and names never go to the logs.

import { createClient } from 'npm:@supabase/supabase-js@2';
import { buildCorsHeaders } from '../_shared/cors.ts';
import { FieldCryptoError, importFieldKeyRing } from '../_shared/ssc/fieldCrypto.ts';
import { handleSurvivorRequest, SURVIVOR_LIMITS, SurvivorRequestError, type SurvivorPorts } from '../_shared/ssc/survivor.ts';
import { checkRateLimitsFailOpen } from '../_shared/rateLimit.ts';

// Current key plus, during a rotation, the previous one (see fieldCrypto.ts).
const keyPromise = importFieldKeyRing((name) => Deno.env.get(name)).catch((err) => err as Error);

Deno.serve(async (req) => {
  const cors = buildCorsHeaders(req);
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
    });

  if (req.method === 'OPTIONS') return new Response(null, { headers: cors });
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);

  const authHeader = req.headers.get('Authorization');
  if (!authHeader) return json({ error: 'Missing Authorization header' }, 401);

  const key = await keyPromise;
  if (key instanceof Error) {
    console.error('ssc-survivor: field key unavailable:', key.message);
    return json({ error: 'Survivor details are unavailable right now' }, 503);
  }

  const asCaller = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, {
    global: { headers: { Authorization: authHeader } },
    auth: { persistSession: false },
  });
  const { data: { user } } = await asCaller.auth.getUser();
  if (!user) return json({ error: 'Unauthorized' }, 401);

  const service = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
    auth: { persistSession: false },
  });

  const callerRpc = async (fn: string, args: Record<string, unknown>) => {
    const { data, error } = await asCaller.rpc(fn, args);
    if (error) {
      // 42501 = refused by the access check.
      throw new SurvivorRequestError(error.code === '42501' ? 'Not allowed' : 'Request failed', error.code === '42501' ? 403 : 400);
    }
    return data as string;
  };

  const ports: SurvivorPorts = {
    authoriseCreate: (organisationId) => callerRpc('ssc_authorise_survivor_create', { p_organisation: organisationId }),
    authoriseRead: (caseId) => callerRpc('ssc_authorise_survivor_read', { p_case: caseId }),
    async store(pseudonym, issuedTo, nameEnc, contactEnc) {
      const { error } = await service.rpc('ssc_store_survivor', {
        p_pseudonym: pseudonym, p_issued_to: issuedTo, p_name_enc: nameEnc, p_contact_enc: contactEnc,
      });
      if (error) throw new Error(`store failed: ${error.code}`);
    },
    async load(pseudonym) {
      const { data, error } = await service.rpc('ssc_load_survivor', { p_pseudonym: pseudonym });
      if (error) throw new Error(`load failed: ${error.code}`);
      const rows = (data ?? []) as { name_enc: string; contact_enc: string | null }[];
      return rows[0] ?? null;
    },
    rekey: {
      async authorise(version) {
        const { error } = await asCaller.rpc('ssc_authorise_rekey', { p_version: version });
        if (error) throw new SurvivorRequestError(error.code === '42501' ? 'Not allowed' : 'Request failed', error.code === '42501' ? 403 : 400);
      },
      async fetch(version, after, limit) {
        const { data, error } = await service.rpc('ssc_rekey_fetch', { p_current_version: version, p_after: after, p_limit: limit });
        if (error) throw new Error(`rekey fetch failed: ${error.code}`);
        return (data ?? []) as { pseudonym_id: string; name_enc: string; contact_enc: string | null }[];
      },
      async swap(row, nameEnc, contactEnc) {
        const { data, error } = await service.rpc('ssc_rekey_survivor', {
          p_pseudonym: row.pseudonym_id, p_old_name_enc: row.name_enc, p_old_contact_enc: row.contact_enc,
          p_new_name_enc: nameEnc, p_new_contact_enc: contactEnc,
        });
        if (error) throw new Error(`rekey swap failed: ${error.code}`);
        return data === true;
      },
      async remaining(version) {
        const { data, error } = await service.rpc('ssc_survivor_key_versions');
        if (error) throw new Error(`rekey count failed: ${error.code}`);
        return ((data ?? []) as { version: string; fields: number }[])
          .filter((r) => r.version !== version).reduce((n, r) => n + Number(r.fields), 0);
      },
      async record(version, rekeyed, failed, remaining) {
        const { error } = await asCaller.rpc('ssc_record_rekey', { p_version: version, p_rekeyed: rekeyed, p_failed: failed, p_remaining: remaining });
        if (error) throw new Error(`rekey record failed: ${error.code}`);
      },
    },
    // Like the sign-in limits, this fails open if the limiter itself is
    // down (and reports that); an explicit "over the limit" always blocks.
    async withinLimit(action, callerId) {
      const { blocked } = await checkRateLimitsFailOpen(service, 'ssc-survivor', [
        { key: `ssc-survivor-${action}:${callerId}`, maxCount: SURVIVOR_LIMITS[action], windowSeconds: 3600 },
      ]);
      return !blocked;
    },
  };

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return json({ error: 'Invalid JSON body' }, 400);
  }

  try {
    return json(await handleSurvivorRequest(body, user.id, key, ports));
  } catch (err) {
    if (err instanceof SurvivorRequestError) return json({ error: err.message }, err.status);
    // Messages here never contain names: only codes and our own text.
    console.error('ssc-survivor:', err instanceof FieldCryptoError ? 'decryption failed' : err instanceof Error ? err.message : 'error');
    return json({ error: 'Could not complete the request' }, 500);
  }
});
