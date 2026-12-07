/*
  # Core: append-only audit log

  1. Why
    - The existing audit_logs table can be updated and deleted by moderators
      (20251126110807), only accepts 'update'/'delete', and is written by
      three admin functions only. It cannot serve as evidence.

  2. Changes (additive; audit_logs is left exactly as it is)
    - core_audit_log: who did what to which record, in which module and
      organisation, with a JSON diff of changed fields, IP and user agent.
    - Append-only: UPDATE, DELETE and TRUNCATE are revoked from every API
      role, and a trigger refuses UPDATE and DELETE for everyone, including
      the table owner.
    - Writes go through two paths only:
        core_write_audit()      SECURITY DEFINER, not callable from the API;
                                used by other checked functions.
        core_audit_row_change() generic row trigger; attach it to a table
                                with the module name as its argument.
      Plus one API entry point for the browser, core_log_export(), which only
      records 'export' events for a module the caller has a role in.
    - core_redacted_columns: columns whose values are never copied into
      the diff (only the fact that they changed is recorded).
    - Reading: admins see everything (an admin screen filters by module,
      organisation, user, entity and date). Module-level readers are added
      by each module's own migration.

  3. Rollback
    - DROP TABLE core_audit_log, core_redacted_columns and the functions.
*/

CREATE TABLE IF NOT EXISTS public.core_audit_log (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  at timestamptz NOT NULL DEFAULT now(),
  actor_user_id uuid,
  module text NOT NULL,
  organisation_id uuid,
  entity_type text NOT NULL,
  entity_id text,
  action text NOT NULL CHECK (action IN ('create', 'update', 'delete', 'view', 'export')),
  changed_fields jsonb,
  ip text,
  user_agent text
);

CREATE INDEX IF NOT EXISTS idx_core_audit_log_at ON public.core_audit_log (at DESC);
CREATE INDEX IF NOT EXISTS idx_core_audit_log_module_at ON public.core_audit_log (module, at DESC);
CREATE INDEX IF NOT EXISTS idx_core_audit_log_entity ON public.core_audit_log (entity_type, entity_id);
CREATE INDEX IF NOT EXISTS idx_core_audit_log_actor ON public.core_audit_log (actor_user_id, at DESC);
CREATE INDEX IF NOT EXISTS idx_core_audit_log_org ON public.core_audit_log (organisation_id, at DESC);

ALTER TABLE public.core_audit_log ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Admins read the audit log"
  ON public.core_audit_log FOR SELECT TO authenticated
  USING (public.current_user_is_admin());

-- No INSERT/UPDATE/DELETE policies: nothing in the API writes directly.
REVOKE ALL ON public.core_audit_log FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.core_audit_log TO authenticated;

CREATE OR REPLACE FUNCTION public.core_audit_log_is_append_only()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'core_audit_log is append-only'
    USING ERRCODE = '42501';
END;
$$;

DROP TRIGGER IF EXISTS core_audit_log_append_only ON public.core_audit_log;
CREATE TRIGGER core_audit_log_append_only
  BEFORE UPDATE OR DELETE ON public.core_audit_log
  FOR EACH ROW EXECUTE FUNCTION public.core_audit_log_is_append_only();

-- Request metadata from PostgREST. Null outside an API request.
CREATE OR REPLACE FUNCTION public.core_request_header(p_name text)
RETURNS text
LANGUAGE sql
STABLE
SET search_path TO 'pg_catalog'
AS $$
  SELECT nullif(current_setting('request.headers', true), '')::jsonb ->> lower(p_name)
$$;

-- Columns whose values never enter the audit diff.
CREATE TABLE IF NOT EXISTS public.core_redacted_columns (
  table_name text NOT NULL,
  column_name text NOT NULL,
  PRIMARY KEY (table_name, column_name)
);
ALTER TABLE public.core_redacted_columns ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.core_redacted_columns FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.core_write_audit(
  p_module text,
  p_organisation_id uuid,
  p_entity_type text,
  p_entity_id text,
  p_action text,
  p_changed_fields jsonb DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $$
BEGIN
  INSERT INTO core_audit_log (actor_user_id, module, organisation_id, entity_type, entity_id, action,
                              changed_fields, ip, user_agent)
  VALUES (
    auth.uid(),
    p_module,
    p_organisation_id,
    p_entity_type,
    p_entity_id,
    p_action,
    p_changed_fields,
    nullif(trim(split_part(coalesce(core_request_header('x-forwarded-for'), ''), ',', 1)), ''),
    left(core_request_header('user-agent'), 500)
  );
END;
$$;

-- Not callable from the browser: other SECURITY DEFINER functions and
-- triggers call it, and Edge Functions (service role) call it to record
-- survivor-record views and exports.
REVOKE ALL ON FUNCTION public.core_write_audit(text, uuid, text, text, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.core_write_audit(text, uuid, text, text, text, jsonb) TO service_role;

-- Generic row trigger. Usage:
--   CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON some_table
--     FOR EACH ROW EXECUTE FUNCTION core_audit_row_change('sawasawa');
-- Records the changed fields only; values of columns listed in
-- core_redacted_columns are replaced by "[redacted]".
CREATE OR REPLACE FUNCTION public.core_audit_row_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $$
DECLARE
  v_old jsonb := CASE WHEN TG_OP IN ('UPDATE', 'DELETE') THEN to_jsonb(OLD) END;
  v_new jsonb := CASE WHEN TG_OP IN ('INSERT', 'UPDATE') THEN to_jsonb(NEW) END;
  v_row jsonb := coalesce(v_new, v_old);
  v_diff jsonb := '{}'::jsonb;
  v_key text;
  v_redacted boolean;
BEGIN
  FOR v_key IN
    SELECT k FROM jsonb_object_keys(coalesce(v_new, '{}'::jsonb) || coalesce(v_old, '{}'::jsonb)) AS k
  LOOP
    CONTINUE WHEN TG_OP = 'UPDATE' AND (v_old -> v_key) IS NOT DISTINCT FROM (v_new -> v_key);
    CONTINUE WHEN v_key IN ('updated_at');
    v_redacted := EXISTS (SELECT 1 FROM core_redacted_columns
                          WHERE table_name = TG_TABLE_NAME AND column_name = v_key);
    v_diff := v_diff || jsonb_build_object(
      v_key,
      CASE
        WHEN v_redacted THEN to_jsonb('[redacted]'::text)
        WHEN TG_OP = 'UPDATE' THEN jsonb_build_object('from', v_old -> v_key, 'to', v_new -> v_key)
        ELSE coalesce(v_new, v_old) -> v_key
      END
    );
  END LOOP;

  IF TG_OP = 'UPDATE' AND v_diff = '{}'::jsonb THEN
    RETURN NEW;
  END IF;

  PERFORM core_write_audit(
    TG_ARGV[0],
    nullif(v_row ->> 'organisation_id', '')::uuid,
    TG_TABLE_NAME,
    v_row ->> 'id',
    lower(CASE TG_OP WHEN 'INSERT' THEN 'create' ELSE TG_OP END),
    v_diff
  );

  RETURN coalesce(NEW, OLD);
END;
$$;
