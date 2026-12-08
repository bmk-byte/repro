/*
  # Sawa Sawa Champions: roles, settings and access helpers

  1. Roles (brief §2.1), added to core_module_role_catalog:
    | Role               | Scope              | Row-level access                                  |
    |--------------------|--------------------|---------------------------------------------------|
    | ssc                | one organisation   | Own cases, referrals, sessions, attendance        |
    | partner_supervisor | one organisation   | Everything an SSC can do, for the whole org;      |
    |                    |                    | approves SSC registrations; submits plans         |
    | coordinator        | all organisations  | Trainings, certification, plans; reads everything |
    |                    |                    | except survivor identity                          |
    | me_officer         | all organisations  | None: indicators, targets, baselines, exports     |
    | programme_officer  | all organisations  | Leadership trainings, meetings, entities,         |
    |                    |                    | partnerships                                      |
    | viewer             | optional org       | None: aggregate dashboards only                   |

    Only the handling SSC and their organisation's partner_supervisor ever
    see survivor identity (ssc_private, next migrations).

  2. Settings (in core_settings, editable by admins and coordinators):
    - sawasawa.rr_stop_types: which first_response_type values stop the 48h
      clock. The programme has not decided; the default is all three.
    - sawasawa.retention_window_days: 90.
    - sawasawa.backdate_grace_hours: a case identified more than this long
      before it is entered needs a reason. 24.

  3. Registration approval: anyone signed in may ask to join as an SSC for
    an organisation; that organisation's partner_supervisor (or an admin)
    approves, which grants the ssc role (source 'approval').

  4. Rollback: delete the catalog rows and settings keys; drop the
    functions and ssc_registration_requests.
*/

INSERT INTO public.core_module_role_catalog (module, role, description, organisation_scoped) VALUES
  ('sawasawa', 'ssc', 'Sawa Sawa Champion: own cases, referrals, sessions and attendance', true),
  ('sawasawa', 'partner_supervisor', 'Partner supervisor: all SSC work in one organisation; approves registrations; submits plans', true),
  ('sawasawa', 'coordinator', 'Programme coordinator: trainings, certification and plans; reads everything except survivor identity', false),
  ('sawasawa', 'me_officer', 'M&E officer: indicators, targets, baselines and exports; aggregates only', false),
  ('sawasawa', 'programme_officer', 'Programme officer: leadership trainings, coordination meetings, entities and partnerships', false),
  ('sawasawa', 'viewer', 'Read-only dashboards; aggregates only; optionally limited to one organisation', false)
ON CONFLICT (module, role) DO NOTHING;

INSERT INTO public.core_settings (key, value, description) VALUES
  ('sawasawa.rr_stop_types', '["legal_advice", "referral", "intervention"]',
   'First response types that stop the 48-hour clock. OPEN QUESTION: the programme has not decided; default is all three.'),
  ('sawasawa.retention_window_days', '90',
   'A champion is active if they logged a case, session or meeting within this many days. OPEN QUESTION: default 90.'),
  ('sawasawa.backdate_grace_hours', '24',
   'Cases identified more than this many hours before they are entered need a backdating reason.')
ON CONFLICT (key) DO NOTHING;

-- Coordinators may change the Sawa Sawa settings (admins already may change all).
CREATE POLICY "Coordinators change Sawa Sawa settings" ON public.core_settings
  FOR UPDATE TO authenticated
  USING (key LIKE 'sawasawa.%' AND public.core_has_module_role('sawasawa', ARRAY['coordinator']))
  WITH CHECK (key LIKE 'sawasawa.%' AND public.core_has_module_role('sawasawa', ARRAY['coordinator']));

DROP TRIGGER IF EXISTS core_settings_audit ON public.core_settings;
CREATE TRIGGER core_settings_audit
  AFTER UPDATE ON public.core_settings
  FOR EACH ROW EXECUTE FUNCTION public.core_audit_row_change('core');

CREATE OR REPLACE FUNCTION public.ssc_setting(p_key text)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $$
  SELECT value FROM core_settings WHERE key = 'sawasawa.' || p_key
$$;

-- ---------------------------------------------------------------------------
-- Access helpers. All SECURITY DEFINER so policies can call them without
-- granting the underlying tables; all keyed on auth.uid().
-- ---------------------------------------------------------------------------

-- Any role in the module, for organisation p_org if given.
CREATE OR REPLACE FUNCTION public.ssc_has_role(p_roles text[], p_org uuid DEFAULT NULL)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $$
  SELECT core_has_module_role('sawasawa', p_roles, p_org)
$$;

CREATE OR REPLACE FUNCTION public.ssc_is_coordinator()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'pg_catalog', 'public'
AS $$ SELECT core_has_module_role('sawasawa', ARRAY['coordinator']) $$;

CREATE OR REPLACE FUNCTION public.ssc_is_programme_officer()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'pg_catalog', 'public'
AS $$ SELECT core_has_module_role('sawasawa', ARRAY['programme_officer']) $$;

-- Supervisor / SSC of a specific organisation. A NULL organisation never matches.
CREATE OR REPLACE FUNCTION public.ssc_is_supervisor_of(p_org uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'pg_catalog', 'public'
AS $$ SELECT p_org IS NOT NULL AND core_has_module_role('sawasawa', ARRAY['partner_supervisor'], p_org) $$;

CREATE OR REPLACE FUNCTION public.ssc_is_ssc_of(p_org uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'pg_catalog', 'public'
AS $$ SELECT p_org IS NOT NULL AND core_has_module_role('sawasawa', ARRAY['ssc'], p_org) $$;

-- Field staff (SSC or supervisor) of the organisation.
CREATE OR REPLACE FUNCTION public.ssc_is_field_of(p_org uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'pg_catalog', 'public'
AS $$ SELECT p_org IS NOT NULL AND core_has_module_role('sawasawa', ARRAY['ssc', 'partner_supervisor'], p_org) $$;

-- Roles that see Sawa Sawa reference data (cycles, guides, providers,
-- workplan): everyone in the module except the aggregate-only roles.
CREATE OR REPLACE FUNCTION public.ssc_is_detail_user()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'pg_catalog', 'public'
AS $$ SELECT core_has_module_role('sawasawa', ARRAY['ssc', 'partner_supervisor', 'coordinator', 'programme_officer']) $$;

REVOKE ALL ON FUNCTION public.ssc_setting(text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.ssc_has_role(text[], uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.ssc_is_coordinator() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.ssc_is_programme_officer() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.ssc_is_supervisor_of(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.ssc_is_ssc_of(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.ssc_is_field_of(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.ssc_is_detail_user() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ssc_setting(text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.ssc_has_role(text[], uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.ssc_is_coordinator() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.ssc_is_programme_officer() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.ssc_is_supervisor_of(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.ssc_is_ssc_of(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.ssc_is_field_of(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.ssc_is_detail_user() TO authenticated, service_role;

-- Sawa Sawa indicators: M&E officers and coordinators set targets and baselines.
CREATE OR REPLACE FUNCTION public.core_can_manage_indicators(p_module text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $$
  SELECT current_user_is_admin()
      OR (p_module = 'sawasawa' AND core_has_module_role('sawasawa', ARRAY['me_officer', 'coordinator']))
$$;

-- ---------------------------------------------------------------------------
-- SSC registration requests
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.ssc_registration_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE CASCADE,
  organisation_id uuid NOT NULL REFERENCES public.core_organisations(id) ON DELETE RESTRICT,
  full_name text NOT NULL CHECK (length(full_name) BETWEEN 2 AND 200),
  phone text CHECK (length(phone) <= 40),
  district_id uuid REFERENCES public.core_districts(id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  review_note text,
  reviewed_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  reviewed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_ssc_registration_pending
  ON public.ssc_registration_requests (user_id, organisation_id) WHERE status = 'pending';

ALTER TABLE public.ssc_registration_requests ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Users ask to join" ON public.ssc_registration_requests
  FOR INSERT TO authenticated
  WITH CHECK (user_id = auth.uid() AND status = 'pending' AND reviewed_by IS NULL);
CREATE POLICY "Users, their supervisors and coordinators read requests" ON public.ssc_registration_requests
  FOR SELECT TO authenticated
  USING (user_id = auth.uid() OR public.ssc_is_supervisor_of(organisation_id)
         OR public.ssc_is_coordinator() OR public.current_user_is_admin());
REVOKE ALL ON public.ssc_registration_requests FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON public.ssc_registration_requests TO authenticated;

DROP TRIGGER IF EXISTS ssc_registration_requests_audit ON public.ssc_registration_requests;
CREATE TRIGGER ssc_registration_requests_audit
  AFTER INSERT OR UPDATE ON public.ssc_registration_requests
  FOR EACH ROW EXECUTE FUNCTION public.core_audit_row_change('sawasawa');

INSERT INTO public.core_notification_types (key, module, description, channels) VALUES
  ('sawasawa.registration_reviewed', 'sawasawa', 'Your request to join as an SSC was reviewed', ARRAY['in_app', 'email']),
  ('sawasawa.case_rr_24h', 'sawasawa', 'A case you handle has had no first response for 24 hours', ARRAY['in_app', 'email']),
  ('sawasawa.case_rr_36h', 'sawasawa', 'A case has had no first response for 36 hours', ARRAY['in_app', 'email']),
  ('sawasawa.case_rr_breached', 'sawasawa', 'A case passed 48 hours without a first response', ARRAY['in_app', 'email']),
  ('sawasawa.plan_reviewed', 'sawasawa', 'An implementation plan was approved or returned', ARRAY['in_app', 'email'])
ON CONFLICT (key) DO NOTHING;
