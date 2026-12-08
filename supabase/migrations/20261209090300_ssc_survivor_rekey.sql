/*
  # Survivor key rotation: accept new key versions, and re-encrypt old records

  1. Fix (needed before any rotation)
    - ssc_private.survivors only accepted ciphertexts starting "v1:". After
      a rotation to v2, saving a new survivor (and so recording a new case)
      would have failed. The two checks now accept any key version
      (v1, v2, ... v999). Existing rows are all v1 and still pass.

  2. Re-encryption (ssc-survivor action 'rekey', run by a platform admin)
    The function never returns names; it decrypts and re-encrypts inside the
    Edge Function, which alone holds the keys. Order, as for reads:
    - ssc_authorise_rekey(version)  AS THE CALLER: platform admins only;
                                    writes an audit entry before anything else.
    - ssc_rekey_fetch(...)          service role: a page of records with any
                                    field not on the current version.
    - ssc_rekey_survivor(...)       service role: swaps the ciphertexts only if
                                    they are still what was read (so a
                                    concurrent change is never overwritten).
    - ssc_survivor_key_versions()   service role: how many fields are on each
                                    version.
    - ssc_record_rekey(...)         AS THE CALLER: audit entry with the counts.
    No survivor values ever enter the audit log: only versions and counts.

  3. Risk to existing data: the checks are replaced with looser ones that
    every existing row satisfies. Nothing is re-encrypted until an admin
    runs the tool after setting a new key.

  4. Rollback: drop the five functions. To restore the old checks, first
    make sure no row uses a version other than v1, then re-add
    CHECK (name_enc LIKE 'v1:%') and the contact equivalent.
*/

ALTER TABLE ssc_private.survivors DROP CONSTRAINT IF EXISTS survivors_name_enc_check;
ALTER TABLE ssc_private.survivors DROP CONSTRAINT IF EXISTS survivors_contact_enc_check;
ALTER TABLE ssc_private.survivors
  ADD CONSTRAINT survivors_name_enc_check CHECK (name_enc ~ '^v[1-9][0-9]{0,2}:');
ALTER TABLE ssc_private.survivors
  ADD CONSTRAINT survivors_contact_enc_check CHECK (contact_enc IS NULL OR contact_enc ~ '^v[1-9][0-9]{0,2}:');

CREATE OR REPLACE FUNCTION public.ssc_authorise_rekey(p_version text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT current_user_is_admin() THEN
    RAISE EXCEPTION 'Only platform admins can re-encrypt survivor records' USING ERRCODE = '42501';
  END IF;
  IF p_version IS NULL OR p_version !~ '^v[1-9][0-9]{0,2}$' THEN
    RAISE EXCEPTION 'Invalid key version' USING ERRCODE = '22023';
  END IF;
  PERFORM core_write_audit('sawasawa', NULL, 'ssc_key_rotation', p_version, 'update',
    jsonb_build_object('step', 'started'));
END;
$$;

CREATE OR REPLACE FUNCTION public.ssc_record_rekey(p_version text, p_rekeyed int, p_failed int, p_remaining int)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT current_user_is_admin() THEN
    RAISE EXCEPTION 'Only platform admins can re-encrypt survivor records' USING ERRCODE = '42501';
  END IF;
  PERFORM core_write_audit('sawasawa', NULL, 'ssc_key_rotation', p_version, 'update',
    jsonb_build_object('step', 'batch', 'rekeyed', p_rekeyed, 'failed', p_failed, 'remaining', p_remaining));
END;
$$;

-- Service role only: records with a field not on the current version,
-- in pseudonym order after p_after (a cursor, so unreadable rows are
-- skipped rather than fetched forever).
CREATE OR REPLACE FUNCTION public.ssc_rekey_fetch(p_current_version text, p_after text, p_limit int)
RETURNS TABLE (pseudonym_id text, name_enc text, contact_enc text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $$
  SELECT s.pseudonym_id, s.name_enc, s.contact_enc
  FROM ssc_private.survivors s
  WHERE (split_part(s.name_enc, ':', 1) <> p_current_version
         OR (s.contact_enc IS NOT NULL AND split_part(s.contact_enc, ':', 1) <> p_current_version))
    AND s.pseudonym_id > coalesce(p_after, '')
  ORDER BY s.pseudonym_id
  LIMIT least(greatest(coalesce(p_limit, 50), 1), 500)
$$;

-- Service role only: compare-and-swap of one record's ciphertexts.
CREATE OR REPLACE FUNCTION public.ssc_rekey_survivor(
  p_pseudonym text, p_old_name_enc text, p_old_contact_enc text, p_new_name_enc text, p_new_contact_enc text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $$
BEGIN
  IF (p_old_contact_enc IS NULL) <> (p_new_contact_enc IS NULL) THEN
    RAISE EXCEPTION 'Re-encryption must not add or remove a contact' USING ERRCODE = '22023';
  END IF;
  UPDATE ssc_private.survivors
     SET name_enc = p_new_name_enc, contact_enc = p_new_contact_enc, updated_at = now()
   WHERE pseudonym_id = p_pseudonym
     AND name_enc = p_old_name_enc
     AND contact_enc IS NOT DISTINCT FROM p_old_contact_enc;
  RETURN FOUND;
END;
$$;

-- Service role only: encrypted fields per key version.
CREATE OR REPLACE FUNCTION public.ssc_survivor_key_versions()
RETURNS TABLE (version text, fields bigint)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $$
  SELECT v, count(*)
  FROM (
    SELECT split_part(name_enc, ':', 1) AS v FROM ssc_private.survivors
    UNION ALL
    SELECT split_part(contact_enc, ':', 1) FROM ssc_private.survivors WHERE contact_enc IS NOT NULL
  ) f
  GROUP BY v
  ORDER BY v
$$;

REVOKE ALL ON FUNCTION public.ssc_authorise_rekey(text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.ssc_record_rekey(text, int, int, int) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.ssc_rekey_fetch(text, text, int) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.ssc_rekey_survivor(text, text, text, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.ssc_survivor_key_versions() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ssc_authorise_rekey(text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.ssc_record_rekey(text, int, int, int) TO authenticated;
GRANT EXECUTE ON FUNCTION public.ssc_rekey_fetch(text, text, int) TO service_role;
GRANT EXECUTE ON FUNCTION public.ssc_rekey_survivor(text, text, text, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.ssc_survivor_key_versions() TO service_role;
