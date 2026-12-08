/*
  # Offline entry: device timestamps and sync conflict flags

  1. Why
    - Sawa Sawa field forms (dialogue sessions, coordination meetings,
      awareness surveys, training attendance and scores) can now be filled
      in with no connection. The phone keeps them in a queue and sends them
      when the connection comes back (src/sawasawa/offline/).
    - Case and survivor data is NEVER queued on the phone: a case needs a
      connection, as before.

  2. Changes (all additive)
    - ssc_sessions, ssc_meetings, ssc_surveys: new nullable column
      device_recorded_at, the time on the phone when the entry was saved.
      NULL for entries sent straight away. Not checked against the server
      clock, because phone clocks can be wrong; it is information, not a
      rule.
    - core_sync_conflicts: one row each time a queued entry, once sent,
      either overwrote a value someone else had changed in the meantime
      ('overwritten'; the queued value wins, last writer wins), or looks
      like a duplicate of an entry already on the server
      ('possible_duplicate'). Supervisors and coordinators review and
      resolve them. Rows hold ids and field names only, never personal data.
    - core_flag_sync_conflict(): the only way to add a row. The caller
      must hold a role in the module for that organisation.
    - core_resolve_sync_conflict(): marks a row resolved.

  3. Risk to existing data: none. New nullable columns with no default
    and a new table. No existing row, policy or route changes.

  4. Rollback
    - DROP FUNCTION core_flag_sync_conflict, core_resolve_sync_conflict;
      DROP TABLE core_sync_conflicts;
      ALTER TABLE ssc_sessions / ssc_meetings / ssc_surveys
        DROP COLUMN device_recorded_at.
*/

ALTER TABLE public.ssc_sessions ADD COLUMN IF NOT EXISTS device_recorded_at timestamptz;
ALTER TABLE public.ssc_meetings ADD COLUMN IF NOT EXISTS device_recorded_at timestamptz;
ALTER TABLE public.ssc_surveys ADD COLUMN IF NOT EXISTS device_recorded_at timestamptz;

COMMENT ON COLUMN public.ssc_sessions.device_recorded_at IS
  'Phone time when the entry was saved offline; NULL if it was sent straight away.';
COMMENT ON COLUMN public.ssc_meetings.device_recorded_at IS
  'Phone time when the entry was saved offline; NULL if it was sent straight away.';
COMMENT ON COLUMN public.ssc_surveys.device_recorded_at IS
  'Phone time when the entry was saved offline; NULL if it was sent straight away.';

CREATE TABLE IF NOT EXISTS public.core_sync_conflicts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  module text NOT NULL REFERENCES public.core_modules(key) ON DELETE CASCADE,
  organisation_id uuid REFERENCES public.core_organisations(id) ON DELETE SET NULL,
  entity_type text NOT NULL CHECK (entity_type ~ '^[a-z_]{1,40}$'),
  entity_id text NOT NULL CHECK (length(entity_id) <= 100),
  kind text NOT NULL CHECK (kind IN ('overwritten', 'possible_duplicate')),
  -- Field names and the other record's id only: never names or free text.
  details jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(details) = 'object' AND length(details::text) <= 2000),
  device_recorded_at timestamptz,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz,
  resolved_by uuid REFERENCES auth.users(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS core_sync_conflicts_open_idx
  ON public.core_sync_conflicts (module, organisation_id) WHERE resolved_at IS NULL;

ALTER TABLE public.core_sync_conflicts ENABLE ROW LEVEL SECURITY;

-- Who reviews conflicts in a module: platform admins everywhere; in Sawa
-- Sawa, coordinators (all organisations) and partner supervisors (their
-- organisation). Other modules have no offline entry yet.
CREATE OR REPLACE FUNCTION public.core_can_review_sync_conflicts(p_module text, p_org uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $$
  SELECT current_user_is_admin()
    OR (p_module = 'sawasawa' AND (
          core_has_module_role('sawasawa', ARRAY['coordinator'])
          OR (p_org IS NOT NULL AND core_has_module_role('sawasawa', ARRAY['partner_supervisor'], p_org))
        ))
$$;

CREATE POLICY "Read own or reviewable sync conflicts" ON public.core_sync_conflicts
  FOR SELECT TO authenticated
  USING (user_id = auth.uid() OR public.core_can_review_sync_conflicts(module, organisation_id));

-- No INSERT/UPDATE/DELETE from the API: the functions below are the only way in.
REVOKE ALL ON public.core_sync_conflicts FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.core_sync_conflicts TO authenticated;
GRANT SELECT ON public.core_sync_conflicts TO service_role;

DROP TRIGGER IF EXISTS core_sync_conflicts_audit ON public.core_sync_conflicts;
CREATE TRIGGER core_sync_conflicts_audit
  AFTER INSERT OR UPDATE ON public.core_sync_conflicts
  FOR EACH ROW EXECUTE FUNCTION public.core_audit_row_change('core');

CREATE OR REPLACE FUNCTION public.core_flag_sync_conflict(
  p_module text,
  p_organisation_id uuid,
  p_entity_type text,
  p_entity_id text,
  p_kind text,
  p_details jsonb DEFAULT '{}'::jsonb,
  p_device_recorded_at timestamptz DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $$
DECLARE
  v_id uuid;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'not signed in' USING ERRCODE = '42501';
  END IF;
  -- Any active role in the module, for that organisation if one is given.
  IF NOT EXISTS (
    SELECT 1
    FROM core_user_module_roles r
    JOIN core_module_role_catalog c ON c.module = r.module AND c.role = r.role
    WHERE r.user_id = auth.uid()
      AND r.module = p_module
      AND r.revoked_at IS NULL
      AND (p_organisation_id IS NULL OR r.organisation_id = p_organisation_id
           OR (r.organisation_id IS NULL AND NOT c.organisation_scoped))
  ) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;

  INSERT INTO core_sync_conflicts (module, organisation_id, entity_type, entity_id, kind, details,
                                   device_recorded_at, user_id)
  VALUES (p_module, p_organisation_id, p_entity_type, p_entity_id, p_kind, coalesce(p_details, '{}'::jsonb),
          p_device_recorded_at, auth.uid())
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.core_resolve_sync_conflict(p_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $$
DECLARE
  v_row core_sync_conflicts%ROWTYPE;
BEGIN
  SELECT * INTO v_row FROM core_sync_conflicts WHERE id = p_id;
  IF NOT FOUND OR NOT core_can_review_sync_conflicts(v_row.module, v_row.organisation_id) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  UPDATE core_sync_conflicts
     SET resolved_at = now(), resolved_by = auth.uid()
   WHERE id = p_id AND resolved_at IS NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.core_can_review_sync_conflicts(text, uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.core_flag_sync_conflict(text, uuid, text, text, text, jsonb, timestamptz) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.core_resolve_sync_conflict(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.core_can_review_sync_conflicts(text, uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.core_flag_sync_conflict(text, uuid, text, text, text, jsonb, timestamptz) TO authenticated;
GRANT EXECUTE ON FUNCTION public.core_resolve_sync_conflict(uuid) TO authenticated;
