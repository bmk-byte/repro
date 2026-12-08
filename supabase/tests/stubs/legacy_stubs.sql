-- Minimal stand-in for the parts of the production schema that the
-- database tests touch. The real migrations in supabase/migrations cannot be
-- replayed on an empty database (cases, countries and several policies were
-- created outside them), so tests load this file, then the specific
-- migration files under test, into an in-memory Postgres (PGlite).
--
-- Keep it small and faithful: copy legacy definitions as they are live,
-- including their flaws, so a migration's fix is proven against the real
-- starting point. Each object notes the migration it mirrors.

-- Supabase roles ------------------------------------------------------------
DO $$ BEGIN
  CREATE ROLE anon NOLOGIN;
  CREATE ROLE authenticated NOLOGIN;
  CREATE ROLE service_role NOLOGIN BYPASSRLS;
  CREATE ROLE supabase_admin NOLOGIN;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;

-- auth schema (same lookups as Supabase's auth.uid() / auth.role()) ----------
CREATE SCHEMA IF NOT EXISTS auth;
GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;

CREATE TABLE auth.users (
  id uuid PRIMARY KEY,
  email text,
  raw_user_meta_data jsonb DEFAULT '{}'::jsonb
);

CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT coalesce(
    nullif(current_setting('request.jwt.claim.sub', true), ''),
    nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub'
  )::uuid
$$;

CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$
  SELECT coalesce(
    nullif(current_setting('request.jwt.claim.role', true), ''),
    nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role'
  )
$$;

-- Supabase Storage: just the two tables policies are written against --------
CREATE SCHEMA IF NOT EXISTS storage;
GRANT USAGE ON SCHEMA storage TO anon, authenticated, service_role;
CREATE TABLE storage.buckets (
  id text PRIMARY KEY,
  name text NOT NULL,
  public boolean DEFAULT false,
  file_size_limit bigint,
  allowed_mime_types text[]
);
CREATE TABLE storage.objects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  bucket_id text REFERENCES storage.buckets(id),
  name text,
  owner uuid,
  created_at timestamptz DEFAULT now()
);
ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON storage.objects TO authenticated;
GRANT ALL ON storage.objects, storage.buckets TO service_role;

-- countries (created outside the migrations; columns per 20261001075948) ------
CREATE TABLE public.countries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  region text,
  code text
);
ALTER TABLE public.countries ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Anyone can read countries" ON public.countries FOR SELECT USING (true);
GRANT SELECT ON public.countries TO anon, authenticated;

-- profiles (columns as added across the 2025-2026 migrations) -----------------
CREATE TABLE public.profiles (
  id uuid PRIMARY KEY REFERENCES auth.users(id),
  email text,
  full_name text,
  role text DEFAULT 'user' CHECK (role IN ('user', 'expert', 'admin')),
  is_moderator boolean DEFAULT false,
  is_admin boolean NOT NULL DEFAULT false,
  is_scorecard_editor boolean DEFAULT false,
  organization text,
  profession text,
  phone_number text,
  country_id uuid REFERENCES public.countries(id),
  created_at timestamptz DEFAULT now(),
  updated_at timestamptz DEFAULT now()
);
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
-- 20251121214908: row-scoped only, no column restriction.
CREATE POLICY "Users can view own profile" ON public.profiles
  FOR SELECT TO authenticated USING (auth.uid() = id);
CREATE POLICY "Users can update own profile" ON public.profiles
  FOR UPDATE TO authenticated USING (auth.uid() = id);
GRANT SELECT, INSERT, UPDATE ON public.profiles TO authenticated;
GRANT ALL ON public.profiles TO service_role;

-- audit_logs (20250528072731) -------------------------------------------------
CREATE TABLE public.audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  table_name text NOT NULL,
  record_id uuid NOT NULL,
  action text NOT NULL CHECK (action IN ('update', 'delete')),
  changes jsonb NOT NULL,
  performed_by uuid,
  performed_at timestamptz DEFAULT now()
);
ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;

-- Role helpers (latest definitions) -----------------------------------------
-- 20260903080000
CREATE FUNCTION public.current_user_is_moderator() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT coalesce((SELECT is_moderator OR is_admin FROM profiles WHERE id = auth.uid()), false)
$$;
CREATE FUNCTION public.current_user_is_admin() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT coalesce((SELECT is_admin FROM profiles WHERE id = auth.uid()), false)
$$;
-- 20251204050602
CREATE FUNCTION public.is_afyanahaki_moderator() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT EXISTS (SELECT 1 FROM profiles WHERE id = auth.uid()
    AND is_moderator = true AND email LIKE '%@afyanahaki.org')
$$;
-- 20261120140000
CREATE FUNCTION public.is_partner_moderator() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT EXISTS (SELECT 1 FROM profiles WHERE id = auth.uid()
    AND is_moderator = true AND NOT (lower(coalesce(email, '')) LIKE '%@afyanahaki.org'))
$$;
-- 20261001075948
CREATE FUNCTION public.is_scorecard_editor() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT coalesce((SELECT is_scorecard_editor FROM profiles WHERE id = auth.uid()), false)
$$;
GRANT EXECUTE ON FUNCTION public.current_user_is_moderator(), public.current_user_is_admin(),
  public.is_afyanahaki_moderator(), public.is_partner_moderator(), public.is_scorecard_editor()
  TO authenticated;

-- 20261001075948, unchanged: admin-only grant of the scorecard editor flag.
CREATE FUNCTION public.admin_set_scorecard_editor(target_email text, should_grant boolean)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog', 'public' AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM profiles WHERE profiles.id = auth.uid() AND profiles.is_admin = true) THEN
    RAISE EXCEPTION 'Only admins can change scorecard editor status';
  END IF;
  UPDATE profiles SET is_scorecard_editor = should_grant WHERE profiles.email = target_email;
  INSERT INTO audit_logs (table_name, record_id, action, performed_by, changes)
  SELECT 'profiles', profiles.id, 'update', auth.uid(),
         jsonb_build_object('is_scorecard_editor', should_grant, 'via', 'admin_set_scorecard_editor')
  FROM profiles WHERE profiles.email = target_email;
END;
$$;
GRANT EXECUTE ON FUNCTION public.admin_set_scorecard_editor(text, boolean) TO authenticated;

-- 20260903090000, unchanged.
CREATE FUNCTION public.admin_set_moderator(target_email text, should_grant boolean)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog', 'public' AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM profiles WHERE profiles.id = auth.uid() AND profiles.is_admin = true) THEN
    RAISE EXCEPTION 'Only admins can change moderator status';
  END IF;
  PERFORM set_config('app.trusted_profile_write', 'on', true);
  UPDATE profiles SET is_moderator = should_grant WHERE profiles.email = target_email;
END;
$$;
-- 20260903080000, unchanged.
CREATE FUNCTION public.admin_set_admin(target_email text, should_grant boolean)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog', 'public' AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM profiles WHERE profiles.id = auth.uid() AND profiles.is_admin = true) THEN
    RAISE EXCEPTION 'Only admins can change admin status';
  END IF;
  PERFORM set_config('app.trusted_profile_write', 'on', true);
  UPDATE profiles SET is_admin = should_grant WHERE profiles.email = target_email;
END;
$$;
GRANT EXECUTE ON FUNCTION public.admin_set_moderator(text, boolean), public.admin_set_admin(text, boolean) TO authenticated;

-- 20260903080000 as deployed (SECURITY DEFINER, so its role check never fires).
CREATE FUNCTION public.protect_privileged_profile_columns() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog', 'public' AS $$
BEGIN
  IF current_setting('request.jwt.claim.role', true) IS DISTINCT FROM 'service_role'
     AND current_user NOT IN ('service_role', 'supabase_admin', 'postgres')
     AND current_setting('app.trusted_profile_write', true) IS DISTINCT FROM 'on' THEN
    NEW.is_moderator := OLD.is_moderator;
    NEW.role := OLD.role;
    NEW.is_admin := OLD.is_admin;
  END IF;
  RETURN NEW;
END;
$$;
-- 20260824113626
CREATE TRIGGER protect_privileged_profile_columns_trigger
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.protect_privileged_profile_columns();

-- cases (created outside the migrations; only the columns reporting reads:
-- see src/lib/data/cases.ts) ------------------------------------------------
CREATE TABLE public.cases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title text,
  country_id uuid REFERENCES public.countries(id),
  moderation_status text DEFAULT 'pending',
  created_at timestamptz DEFAULT now()
);
ALTER TABLE public.cases ENABLE ROW LEVEL SECURITY;

-- scorecard_submissions (20261001075948, columns reporting reads) -------------
CREATE TABLE public.scorecard_submissions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  country_id uuid REFERENCES public.countries(id) ON DELETE CASCADE,
  version integer DEFAULT 1,
  status text DEFAULT 'draft' CHECK (status IN ('draft', 'submitted', 'published')),
  created_at timestamptz DEFAULT now(),
  submitted_at timestamptz
);
ALTER TABLE public.scorecard_submissions ENABLE ROW LEVEL SECURITY;

-- rate_limits (20260903071500) -------------------------------------------------
CREATE TABLE public.rate_limits (
  key text PRIMARY KEY,
  count int NOT NULL DEFAULT 0,
  window_start timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.rate_limits ENABLE ROW LEVEL SECURITY;
