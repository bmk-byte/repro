/*
  # Core: per-module roles

  1. Why
    - Roles today are flags on profiles (is_moderator, is_admin,
      is_scorecard_editor) and apply to the whole platform. Sawa Sawa needs
      roles scoped to one module and, for most roles, one organisation.

  2. Changes (additive)
    - core_modules: repropulse, scorecard, sawasawa.
    - core_module_role_catalog: the roles each module accepts. Sawa Sawa's
      roles are added by its own migration (Phase 2).
    - core_user_module_roles: user, module, organisation (NULL = all
      organisations), role, granted_by, granted_at, revoked_at, source.
      Revoking sets revoked_at; rows are never deleted, so history stays.
    - core_has_module_role(module, roles[], organisation?): THE check used by
      every new access rule and function. With an organisation, a
      cross-organisation role (organisation NULL) also counts.
    - core_module_role_organisations(module, roles[]): the organisations a
      caller holds those roles in (NULL entry = all).

  3. Existing access is carried over exactly, and stays driven by the flags
    - Backfill from the legacy flags (source = 'legacy_flags'):
        is_admin                          -> repropulse admin
        moderator, @afyanahaki.org email  -> repropulse moderator (all orgs)
        moderator, any other email        -> repropulse partner_moderator
                                             (their organisation, if matched)
        everyone                          -> repropulse member
        is_scorecard_editor               -> scorecard editor
    - The flags stay authoritative for RePropulse and scorecard access rules,
      which are not changed in this phase. A trigger on profiles re-derives
      the legacy rows whenever a flag, email or organisation changes, so the
      admin_set_* functions and the sign-up allow-lists keep both in step.
    - Parity test: src/test/db/moduleRoles.test.ts proves, for every kind of
      user, that each legacy check and the new check agree.
    - RePropulse and scorecard roles are therefore read-only in the new admin
      screen; they are still granted with the existing admin screens.

  4. Granting Sawa Sawa roles
    - core_grant_module_role / core_revoke_module_role: admins only, audited.
      They refuse the legacy modules (see 3).

  5. Rollback
    - DROP the trigger core_sync_legacy_roles_trigger on profiles, then the
      tables and functions created here.
*/

CREATE TABLE IF NOT EXISTS public.core_modules (
  key text PRIMARY KEY,
  name text NOT NULL,
  path text NOT NULL,
  sort_order int NOT NULL DEFAULT 0
);

INSERT INTO public.core_modules (key, name, path, sort_order) VALUES
  ('repropulse', 'RePropulse', '/', 1),
  ('scorecard', 'Maputo Protocol Scorecard', '/scorecard', 2),
  ('sawasawa', 'Sawa Sawa Champions', '/sawasawa', 3)
ON CONFLICT (key) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.core_module_role_catalog (
  module text NOT NULL REFERENCES public.core_modules(key),
  role text NOT NULL,
  description text NOT NULL,
  organisation_scoped boolean NOT NULL DEFAULT false,
  PRIMARY KEY (module, role)
);

INSERT INTO public.core_module_role_catalog (module, role, description, organisation_scoped) VALUES
  ('repropulse', 'member', 'Signed-in user: reads approved cases and submits content', false),
  ('repropulse', 'moderator', 'Afya na Haki moderator: all cases', false),
  ('repropulse', 'partner_moderator', 'Partner organisation moderator: own uploads only', true),
  ('repropulse', 'admin', 'Platform administrator', false),
  ('scorecard', 'editor', 'Edits and publishes scorecard assessments', false)
ON CONFLICT (module, role) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.core_user_module_roles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  module text NOT NULL,
  organisation_id uuid REFERENCES public.core_organisations(id) ON DELETE RESTRICT,
  role text NOT NULL,
  source text NOT NULL DEFAULT 'admin' CHECK (source IN ('admin', 'legacy_flags', 'approval')),
  granted_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  granted_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz,
  revoked_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  FOREIGN KEY (module, role) REFERENCES public.core_module_role_catalog(module, role)
);

-- One active grant per user, module, organisation and role.
CREATE UNIQUE INDEX IF NOT EXISTS core_user_module_roles_active_unique
  ON public.core_user_module_roles (user_id, module, coalesce(organisation_id, '00000000-0000-0000-0000-000000000000'::uuid), role)
  WHERE revoked_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_core_user_module_roles_lookup
  ON public.core_user_module_roles (user_id, module) WHERE revoked_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_core_user_module_roles_org
  ON public.core_user_module_roles (module, organisation_id) WHERE revoked_at IS NULL;

ALTER TABLE public.core_modules ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.core_module_role_catalog ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.core_user_module_roles ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Signed-in users read the module list" ON public.core_modules
  FOR SELECT TO authenticated USING (true);
CREATE POLICY "Signed-in users read the role catalog" ON public.core_module_role_catalog
  FOR SELECT TO authenticated USING (true);
CREATE POLICY "Users read their own module roles" ON public.core_user_module_roles
  FOR SELECT TO authenticated USING (user_id = auth.uid());
CREATE POLICY "Admins read all module roles" ON public.core_user_module_roles
  FOR SELECT TO authenticated USING (public.current_user_is_admin());

-- Read-only from the API; changes go through the functions below.
REVOKE ALL ON public.core_modules, public.core_module_role_catalog, public.core_user_module_roles
  FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.core_modules, public.core_module_role_catalog, public.core_user_module_roles TO authenticated;

-- ---------------------------------------------------------------------------
-- The check
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.core_has_module_role(
  p_module text,
  p_roles text[],
  p_organisation_id uuid DEFAULT NULL
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $$
  -- A grant with no organisation counts for every organisation, but only
  -- for roles that are not organisation-scoped. An organisation-scoped role
  -- with no organisation (e.g. a partner moderator whose free-text
  -- organisation matched nothing) never matches a specific organisation.
  SELECT EXISTS (
    SELECT 1
    FROM core_user_module_roles r
    JOIN core_module_role_catalog c ON c.module = r.module AND c.role = r.role
    WHERE r.user_id = auth.uid()
      AND r.module = p_module
      AND r.role = ANY (p_roles)
      AND r.revoked_at IS NULL
      AND (
        p_organisation_id IS NULL
        OR r.organisation_id = p_organisation_id
        OR (r.organisation_id IS NULL AND NOT c.organisation_scoped)
      )
  )
$$;

-- Organisations in which the caller holds one of the roles. A NULL entry
-- means "all organisations".
CREATE OR REPLACE FUNCTION public.core_module_role_organisations(p_module text, p_roles text[])
RETURNS SETOF uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $$
  SELECT DISTINCT r.organisation_id
  FROM core_user_module_roles r
  WHERE r.user_id = auth.uid()
    AND r.module = p_module
    AND r.role = ANY (p_roles)
    AND r.revoked_at IS NULL
$$;

REVOKE ALL ON FUNCTION public.core_has_module_role(text, text[], uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.core_module_role_organisations(text, text[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.core_has_module_role(text, text[], uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.core_module_role_organisations(text, text[]) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Legacy flags -> module roles
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.core_sync_legacy_roles(p_user_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $$
DECLARE
  v_profile profiles%ROWTYPE;
  v_is_afyanahaki boolean;
  -- Desired legacy-derived grants, as [{module, role, organisation_id}].
  v_desired jsonb := '[]'::jsonb;
BEGIN
  SELECT * INTO v_profile FROM profiles WHERE id = p_user_id;

  IF FOUND THEN
    v_is_afyanahaki := lower(coalesce(v_profile.email, '')) LIKE '%@afyanahaki.org';

    v_desired := v_desired || jsonb_build_object('module', 'repropulse', 'role', 'member');
    IF v_profile.is_admin THEN
      v_desired := v_desired || jsonb_build_object('module', 'repropulse', 'role', 'admin');
    END IF;
    IF coalesce(v_profile.is_moderator, false) AND v_is_afyanahaki THEN
      v_desired := v_desired || jsonb_build_object('module', 'repropulse', 'role', 'moderator');
    ELSIF coalesce(v_profile.is_moderator, false) THEN
      v_desired := v_desired || jsonb_build_object('module', 'repropulse', 'role', 'partner_moderator',
                                                   'organisation_id', v_profile.organisation_id);
    END IF;
    IF coalesce(v_profile.is_scorecard_editor, false) THEN
      v_desired := v_desired || jsonb_build_object('module', 'scorecard', 'role', 'editor');
    END IF;
  END IF;

  -- Revoke legacy rows that no longer apply.
  UPDATE core_user_module_roles r
  SET revoked_at = now(), revoked_by = auth.uid()
  WHERE r.user_id = p_user_id
    AND r.source = 'legacy_flags'
    AND r.revoked_at IS NULL
    AND NOT EXISTS (
      SELECT 1 FROM jsonb_to_recordset(v_desired) AS d(module text, role text, organisation_id uuid)
      WHERE d.module = r.module AND d.role = r.role
        AND d.organisation_id IS NOT DISTINCT FROM r.organisation_id
    );

  -- Add the ones that are missing.
  INSERT INTO core_user_module_roles (user_id, module, role, organisation_id, source, granted_by)
  SELECT p_user_id, d.module, d.role, d.organisation_id, 'legacy_flags', auth.uid()
  FROM jsonb_to_recordset(v_desired) AS d(module text, role text, organisation_id uuid)
  WHERE NOT EXISTS (
    SELECT 1 FROM core_user_module_roles r
    WHERE r.user_id = p_user_id AND r.source = 'legacy_flags' AND r.revoked_at IS NULL
      AND r.module = d.module AND r.role = d.role
      AND r.organisation_id IS NOT DISTINCT FROM d.organisation_id
  );
END;
$$;

REVOKE ALL ON FUNCTION public.core_sync_legacy_roles(uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.core_sync_legacy_roles_trigger()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $$
BEGIN
  PERFORM core_sync_legacy_roles(NEW.id);
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS core_sync_legacy_roles_trigger ON public.profiles;
CREATE TRIGGER core_sync_legacy_roles_trigger
  AFTER INSERT OR UPDATE OF is_moderator, is_admin, is_scorecard_editor, email, organisation_id
  ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.core_sync_legacy_roles_trigger();

-- Backfill every existing profile.
DO $$
DECLARE
  v_id uuid;
BEGIN
  FOR v_id IN SELECT id FROM public.profiles LOOP
    PERFORM public.core_sync_legacy_roles(v_id);
  END LOOP;
END $$;

-- ---------------------------------------------------------------------------
-- Granting (Sawa Sawa and future modules)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.core_grant_module_role(
  p_user_id uuid,
  p_module text,
  p_role text,
  p_organisation_id uuid DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $$
DECLARE
  v_scoped boolean;
  v_id uuid;
BEGIN
  IF NOT current_user_is_admin() THEN
    RAISE EXCEPTION 'Only admins can grant module roles' USING ERRCODE = '42501';
  END IF;
  IF p_module IN ('repropulse', 'scorecard') THEN
    RAISE EXCEPTION 'RePropulse and scorecard roles are still managed with the existing admin screens';
  END IF;

  SELECT organisation_scoped INTO v_scoped
  FROM core_module_role_catalog WHERE module = p_module AND role = p_role;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Unknown role % for module %', p_role, p_module;
  END IF;
  IF v_scoped AND p_organisation_id IS NULL THEN
    RAISE EXCEPTION 'Role % in % must be granted for a specific organisation', p_role, p_module;
  END IF;

  SELECT id INTO v_id FROM core_user_module_roles
  WHERE user_id = p_user_id AND module = p_module AND role = p_role AND revoked_at IS NULL
    AND organisation_id IS NOT DISTINCT FROM p_organisation_id;
  IF FOUND THEN
    RETURN v_id;
  END IF;

  INSERT INTO core_user_module_roles (user_id, module, role, organisation_id, source, granted_by)
  VALUES (p_user_id, p_module, p_role, p_organisation_id, 'admin', auth.uid())
  RETURNING id INTO v_id;

  PERFORM core_write_audit(p_module, p_organisation_id, 'core_user_module_roles', v_id::text, 'create',
    jsonb_build_object('user_id', p_user_id, 'role', p_role));
  RETURN v_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.core_revoke_module_role(p_grant_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $$
DECLARE
  v_row core_user_module_roles%ROWTYPE;
BEGIN
  IF NOT current_user_is_admin() THEN
    RAISE EXCEPTION 'Only admins can revoke module roles' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_row FROM core_user_module_roles WHERE id = p_grant_id AND revoked_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'No active grant %', p_grant_id;
  END IF;
  IF v_row.source = 'legacy_flags' THEN
    RAISE EXCEPTION 'This role comes from the existing admin screens; change it there';
  END IF;

  UPDATE core_user_module_roles SET revoked_at = now(), revoked_by = auth.uid() WHERE id = p_grant_id;

  PERFORM core_write_audit(v_row.module, v_row.organisation_id, 'core_user_module_roles', p_grant_id::text, 'delete',
    jsonb_build_object('user_id', v_row.user_id, 'role', v_row.role));
END;
$$;

-- Admin listing with names and organisations, for the admin screen.
CREATE OR REPLACE FUNCTION public.core_list_module_roles(p_module text DEFAULT NULL)
RETURNS TABLE (
  id uuid, user_id uuid, email text, full_name text, module text, role text,
  organisation_id uuid, organisation_name text, source text, granted_at timestamptz
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $$
BEGIN
  IF NOT current_user_is_admin() THEN
    RAISE EXCEPTION 'Only admins can list module roles' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
  SELECT r.id, r.user_id, p.email, p.full_name, r.module, r.role,
         r.organisation_id, o.name, r.source, r.granted_at
  FROM core_user_module_roles r
  LEFT JOIN profiles p ON p.id = r.user_id
  LEFT JOIN core_organisations o ON o.id = r.organisation_id
  WHERE r.revoked_at IS NULL
    AND (p_module IS NULL OR r.module = p_module)
    -- "member" is everyone; listing it adds nothing.
    AND NOT (r.module = 'repropulse' AND r.role = 'member')
  ORDER BY r.module, r.role, p.email;
END;
$$;

-- The only browser entry point into the audit log: records an export the
-- caller has just made, in a module they hold a role in.
CREATE OR REPLACE FUNCTION public.core_log_export(
  p_module text,
  p_organisation_id uuid,
  p_entity_type text,
  p_details jsonb DEFAULT '{}'::jsonb
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM core_user_module_roles
                 WHERE user_id = auth.uid() AND module = p_module AND revoked_at IS NULL) THEN
    RAISE EXCEPTION 'No role in module %', p_module USING ERRCODE = '42501';
  END IF;
  PERFORM core_write_audit(p_module, p_organisation_id, p_entity_type, NULL, 'export',
    coalesce(p_details, '{}'::jsonb));
END;
$$;

REVOKE ALL ON FUNCTION public.core_grant_module_role(uuid, text, text, uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.core_revoke_module_role(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.core_list_module_roles(text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.core_log_export(text, uuid, text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.core_grant_module_role(uuid, text, text, uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.core_revoke_module_role(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.core_list_module_roles(text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.core_log_export(text, uuid, text, jsonb) TO authenticated;
