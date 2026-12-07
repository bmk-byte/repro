/*
  # Core: organisations and districts (shared by all modules)

  1. Why
    - There is no organisations table today. A user's organisation is free
      text in profiles.organization (picked from
      src/constants/organizations.ts or typed under "Other"), and cases keep a
      free-text partner. Module roles (next migrations) need a real
      organisation id to scope access to.
    - There is no district level. Sawa Sawa data is recorded by district.

  2. Changes (additive only)
    - core_organisations: id, name, short_name, country_id, aliases, active.
      Seeded with the 20 partner organisations and Afya na Haki. Partner
      names keep their exact dropdown spelling; aliases cover known variants
      (acronyms, the spellings in is_restricted_organization()).
    - core_normalise_org_name(): case- and punctuation-insensitive key used
      for matching.
    - profiles.organisation_id: new NULLABLE column, backfilled by matching
      profiles.organization against names and aliases. Unmatched free-text
      values stay as they are; core_unmatched_organisation_names lists them
      for admins.
    - profiles.organisation_id is locked against self-editing, like the
      other privileged columns (only admins, the service role and SQL Editor
      sessions may change it). Access is never derived from it: module roles
      carry their own organisation.
    - core_districts: id, country_id, name. Empty on purpose: the
      authoritative district list is an open question (see the Phase 1 PR).

  3. Not changed
    - profiles.organization and cases.partner are untouched and keep working.

  4. Rollback
    - DROP VIEW core_unmatched_organisation_names; ALTER TABLE profiles DROP
      COLUMN organisation_id; DROP TABLE core_districts, core_organisations;
      DROP FUNCTION core_normalise_org_name(text); re-run
      protect_privileged_profile_columns() from
      20261207090000_enforce_privileged_profile_column_lock.sql.
*/

CREATE OR REPLACE FUNCTION public.core_normalise_org_name(p_name text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path TO 'pg_catalog'
AS $$
  SELECT nullif(regexp_replace(lower(coalesce(p_name, '')), '[^a-z0-9]', '', 'g'), '')
$$;

CREATE TABLE IF NOT EXISTS public.core_organisations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL UNIQUE,
  short_name text,
  country_id uuid REFERENCES public.countries(id) ON DELETE SET NULL,
  aliases text[] NOT NULL DEFAULT '{}',
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.core_organisations ENABLE ROW LEVEL SECURITY;

-- Organisation names are not sensitive and every signed-in user needs them
-- for pickers. Changes go through admins only.
CREATE POLICY "Signed-in users can read organisations"
  ON public.core_organisations FOR SELECT TO authenticated USING (true);
CREATE POLICY "Admins manage organisations"
  ON public.core_organisations FOR ALL TO authenticated
  USING (public.current_user_is_admin())
  WITH CHECK (public.current_user_is_admin());

GRANT SELECT ON public.core_organisations TO authenticated;
GRANT INSERT, UPDATE ON public.core_organisations TO authenticated;

INSERT INTO public.core_organisations (name, short_name, aliases) VALUES
  ('Afya na Haki', 'Ahaki', ARRAY['Afya Na Haki', 'LIRA Programme']),
  ('CENTER FOR HEALTH, HUMAN RIGHTS AND DEVELOPMENT (CEHURD)', 'CEHURD',
     ARRAY['Center for Health, Human Rights and Development', 'Centre for Health, Human Rights and Development']),
  ('CENTRE FOR COMMUNITY LAW', NULL, '{}'),
  ('CENTRE FOR WOMEN JUSTICE UGANDA (CWJU)', 'CWJU', ARRAY['Centre for Women Justice Uganda']),
  ('COSWA', 'COSWA', '{}'),
  ('DUMAIC GLOBAL HEALTH', NULL, ARRAY['Dumaic Global Health']),
  ('FEMME FORTE', NULL, ARRAY['Femme Forte Uganda']),
  ('ISLAMIC WOMEN''S INITIATIVE FOR JUSTICE LAW AND PEACE (IWILAP)', 'IWILAP',
     ARRAY['Islamic Women''s Initiative for Justice Law and Peace']),
  ('KELIN', 'KELIN', '{}'),
  ('LAWYERS ALERT', NULL, '{}'),
  ('LEAN ON ME FOUNDATION', NULL, '{}'),
  ('NIFIN''AKANGA', NULL, '{}'),
  ('SPRINGS PUBLIC INTEREST HUB', NULL, ARRAY['The Hub', 'SPI Hub']),
  ('THE AFRICAN INSTITUTE FOR INVESTIGATIVE JOURNALISM (AIIJ)', 'AIIJ',
     ARRAY['The African Institute for Investigative Journalism']),
  ('UBUNTU JUSTICE CENTER', NULL, ARRAY['Ubuntu Justice Centre']),
  ('UBUNTU YOUTH ORGANIZATION', NULL, '{}'),
  ('VISION SPRING INITIATIVES', NULL, '{}'),
  ('VITAL RIGHTS FOUNDATION', NULL, '{}'),
  ('WOMEN WITH A MISSION', NULL, '{}'),
  ('WOMEN''S ACTION GROUP', NULL, '{}'),
  -- The dropdown says WSLA; is_restricted_organization() says WLSA. Whether
  -- these are the same organisation is an open question: only the dropdown
  -- spelling is matched until someone confirms.
  ('WSLA', 'WSLA', '{}')
ON CONFLICT (name) DO NOTHING;

-- Lookup by name, short name or alias, ignoring case and punctuation.
CREATE OR REPLACE FUNCTION public.core_find_organisation(p_name text)
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $$
  SELECT o.id
  FROM core_organisations o
  WHERE core_normalise_org_name(p_name) IS NOT NULL
    AND (core_normalise_org_name(o.name) = core_normalise_org_name(p_name)
      OR core_normalise_org_name(o.short_name) = core_normalise_org_name(p_name)
      OR EXISTS (SELECT 1 FROM unnest(o.aliases) a WHERE core_normalise_org_name(a) = core_normalise_org_name(p_name)))
  ORDER BY o.created_at
  LIMIT 1
$$;

ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS organisation_id uuid REFERENCES public.core_organisations(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_profiles_organisation_id ON public.profiles (organisation_id);

-- Backfill. Afya na Haki staff are identified by email domain, as the
-- existing access rules do.
UPDATE public.profiles p
SET organisation_id = coalesce(
  public.core_find_organisation(p.organization),
  CASE WHEN lower(coalesce(p.email, '')) LIKE '%@afyanahaki.org'
       THEN (SELECT id FROM public.core_organisations WHERE name = 'Afya na Haki') END
)
WHERE p.organisation_id IS NULL;

-- New profiles (sign-up, via handle_new_auth_user) get their organisation
-- matched the same way. Later changes to organisation_id are admin-only (see
-- the lock below); editing the free-text field does not move a user.
CREATE OR REPLACE FUNCTION public.core_set_profile_organisation()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $$
BEGIN
  IF NEW.organisation_id IS NULL THEN
    NEW.organisation_id := coalesce(
      core_find_organisation(NEW.organization),
      CASE WHEN lower(coalesce(NEW.email, '')) LIKE '%@afyanahaki.org'
           THEN (SELECT id FROM core_organisations WHERE name = 'Afya na Haki') END
    );
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS core_set_profile_organisation_trigger ON public.profiles;
CREATE TRIGGER core_set_profile_organisation_trigger
  BEFORE INSERT ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.core_set_profile_organisation();

-- Free-text organisation values that matched nothing, for admins to resolve.
CREATE OR REPLACE VIEW public.core_unmatched_organisation_names
WITH (security_invoker = true) AS
SELECT trim(organization) AS organisation_text, count(*) AS user_count
FROM public.profiles
WHERE organisation_id IS NULL AND nullif(trim(organization), '') IS NOT NULL
GROUP BY trim(organization);

-- Keep organisation_id out of users' own hands, alongside the other
-- privileged columns (see 20261207090000).
CREATE OR REPLACE FUNCTION public.protect_privileged_profile_columns()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY INVOKER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_claim_role text := coalesce(
    nullif(current_setting('request.jwt.claim.role', true), ''),
    nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role'
  );
BEGIN
  IF v_claim_role IS DISTINCT FROM 'service_role'
     AND current_user NOT IN ('service_role', 'supabase_admin', 'postgres')
     AND current_setting('app.trusted_profile_write', true) IS DISTINCT FROM 'on' THEN
    NEW.is_moderator := OLD.is_moderator;
    NEW.role := OLD.role;
    NEW.is_admin := OLD.is_admin;
    NEW.is_scorecard_editor := OLD.is_scorecard_editor;
    NEW.organisation_id := OLD.organisation_id;
  END IF;

  RETURN NEW;
END;
$function$;

CREATE TABLE IF NOT EXISTS public.core_districts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  country_id uuid NOT NULL REFERENCES public.countries(id) ON DELETE CASCADE,
  name text NOT NULL,
  region text,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (country_id, name)
);

ALTER TABLE public.core_districts ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Signed-in users can read districts"
  ON public.core_districts FOR SELECT TO authenticated USING (true);
CREATE POLICY "Admins manage districts"
  ON public.core_districts FOR ALL TO authenticated
  USING (public.current_user_is_admin())
  WITH CHECK (public.current_user_is_admin());
GRANT SELECT, INSERT, UPDATE ON public.core_districts TO authenticated;

REVOKE ALL ON FUNCTION public.core_find_organisation(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.core_find_organisation(text) TO authenticated;
