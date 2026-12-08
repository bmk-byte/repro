/*
  # Sawa Sawa Champions: champion registry and training (brief §2.2)

  1. Tables
    - ssc_cohorts: intake groups (e.g. "Uganda pilot 2026").
    - ssc_champions: one per champion. Linked to a core user once they sign
      up (user_id may be empty for imported pilot champions until then;
      linked automatically by email). Organisation, country, district,
      cohort, sex (for disaggregation), certification status, active flag
      and last activity date (kept by the nightly retention job).
    - ssc_training_cycles: type (initial/refresher/advanced_leadership),
      country, venue, dates, facilitators, status.
    - ssc_training_applications: applications to a cycle, with shortlisting.
    - ssc_training_participants: who takes part in a cycle.
    - ssc_training_attendance: one row per participant per day.
    - ssc_assessments: post-training score and pass mark.
    - ssc_certifications: one per participant per cycle: the rule's result,
      a unique verification code and any coordinator override.

  2. Certification rule (ssc_evaluate_certification): certified when the
    participant attended every day of the cycle and passed the assessment.
    For `initial` cycles this sets the champion's certification status.
    Only coordinators run it or override it; overrides need a reason and
    are audited. /sawasawa/verify/<code> uses ssc_verify_certificate, which
    anyone may call and which returns only the name, cycle and status.

  3. Access
    - Coordinators manage everything here. Programme officers manage
      advanced_leadership cycles (brief: "leadership trainings").
    - Partner supervisors read and register their organisation's champions.
    - SSCs read their own champion record and their own training records.
    - M&E officers and viewers: no row-level access (indicators only).

  4. Rollback: drop the ssc_* tables and functions created here.
*/

CREATE TABLE IF NOT EXISTS public.ssc_cohorts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL UNIQUE,
  country_id uuid REFERENCES public.countries(id) ON DELETE SET NULL,
  started_on date,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.ssc_champions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid UNIQUE REFERENCES auth.users(id) ON DELETE SET NULL,
  full_name text NOT NULL CHECK (length(full_name) BETWEEN 2 AND 200),
  email text CHECK (email IS NULL OR email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  phone text CHECK (length(phone) <= 40),
  sex text NOT NULL DEFAULT 'not_stated' CHECK (sex IN ('female', 'male', 'intersex', 'not_stated')),
  organisation_id uuid NOT NULL REFERENCES public.core_organisations(id) ON DELETE RESTRICT,
  country_id uuid REFERENCES public.countries(id) ON DELETE SET NULL,
  district_id uuid REFERENCES public.core_districts(id) ON DELETE SET NULL,
  cohort_id uuid REFERENCES public.ssc_cohorts(id) ON DELETE SET NULL,
  certification_status text NOT NULL DEFAULT 'enrolled'
    CHECK (certification_status IN ('enrolled', 'certified', 'not_certified')),
  active boolean NOT NULL DEFAULT true,
  last_activity_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_ssc_champions_email ON public.ssc_champions (lower(email)) WHERE email IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_ssc_champions_org ON public.ssc_champions (organisation_id);

-- The champion record of the signed-in user, if any.
CREATE OR REPLACE FUNCTION public.ssc_my_champion_id()
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'pg_catalog', 'public'
AS $$ SELECT id FROM ssc_champions WHERE user_id = auth.uid() $$;
REVOKE ALL ON FUNCTION public.ssc_my_champion_id() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ssc_my_champion_id() TO authenticated, service_role;

-- Organisation of a champion (for policies on child tables).
CREATE OR REPLACE FUNCTION public.ssc_champion_org(p_champion uuid)
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'pg_catalog', 'public'
AS $$ SELECT organisation_id FROM ssc_champions WHERE id = p_champion $$;
REVOKE ALL ON FUNCTION public.ssc_champion_org(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ssc_champion_org(uuid) TO authenticated, service_role;

-- Link a champion to their account by email, both ways round.
CREATE OR REPLACE FUNCTION public.ssc_link_champion_by_email()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $$
BEGIN
  IF TG_TABLE_NAME = 'ssc_champions' THEN
    IF NEW.user_id IS NULL AND NEW.email IS NOT NULL THEN
      SELECT p.id INTO NEW.user_id FROM profiles p
      WHERE lower(p.email) = lower(NEW.email)
        AND NOT EXISTS (SELECT 1 FROM ssc_champions c WHERE c.user_id = p.id AND c.id <> NEW.id);
    END IF;
    NEW.updated_at := now();
    RETURN NEW;
  END IF;
  -- profiles: a new account picks up a waiting champion record.
  UPDATE ssc_champions SET user_id = NEW.id
  WHERE user_id IS NULL AND email IS NOT NULL AND lower(email) = lower(NEW.email)
    AND NOT EXISTS (SELECT 1 FROM ssc_champions c WHERE c.user_id = NEW.id);
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS ssc_champions_link ON public.ssc_champions;
CREATE TRIGGER ssc_champions_link BEFORE INSERT OR UPDATE ON public.ssc_champions
  FOR EACH ROW EXECUTE FUNCTION public.ssc_link_champion_by_email();
DROP TRIGGER IF EXISTS ssc_profiles_link_champion ON public.profiles;
CREATE TRIGGER ssc_profiles_link_champion AFTER INSERT ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.ssc_link_champion_by_email();

CREATE TABLE IF NOT EXISTS public.ssc_training_cycles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title text NOT NULL,
  type text NOT NULL CHECK (type IN ('initial', 'refresher', 'advanced_leadership')),
  country_id uuid REFERENCES public.countries(id) ON DELETE SET NULL,
  cohort_id uuid REFERENCES public.ssc_cohorts(id) ON DELETE SET NULL,
  venue text,
  start_date date NOT NULL,
  end_date date NOT NULL,
  facilitators text[] NOT NULL DEFAULT '{}',
  pass_mark numeric NOT NULL DEFAULT 60 CHECK (pass_mark BETWEEN 0 AND 100),
  status text NOT NULL DEFAULT 'planning'
    CHECK (status IN ('planning', 'applications_open', 'shortlisting', 'delivered', 'reported')),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (end_date >= start_date AND end_date - start_date <= 60)
);

CREATE TABLE IF NOT EXISTS public.ssc_training_applications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  cycle_id uuid NOT NULL REFERENCES public.ssc_training_cycles(id) ON DELETE CASCADE,
  champion_id uuid NOT NULL REFERENCES public.ssc_champions(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'applied' CHECK (status IN ('applied', 'shortlisted', 'not_shortlisted', 'withdrawn')),
  note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (cycle_id, champion_id)
);

CREATE TABLE IF NOT EXISTS public.ssc_training_participants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  cycle_id uuid NOT NULL REFERENCES public.ssc_training_cycles(id) ON DELETE CASCADE,
  champion_id uuid NOT NULL REFERENCES public.ssc_champions(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (cycle_id, champion_id)
);

CREATE TABLE IF NOT EXISTS public.ssc_training_attendance (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  participant_id uuid NOT NULL REFERENCES public.ssc_training_participants(id) ON DELETE CASCADE,
  day date NOT NULL,
  present boolean NOT NULL DEFAULT true,
  recorded_by uuid DEFAULT auth.uid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (participant_id, day)
);

CREATE TABLE IF NOT EXISTS public.ssc_assessments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  participant_id uuid NOT NULL UNIQUE REFERENCES public.ssc_training_participants(id) ON DELETE CASCADE,
  score numeric NOT NULL CHECK (score BETWEEN 0 AND 100),
  assessed_on date NOT NULL DEFAULT current_date,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.ssc_certifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  participant_id uuid NOT NULL UNIQUE REFERENCES public.ssc_training_participants(id) ON DELETE CASCADE,
  cycle_id uuid NOT NULL REFERENCES public.ssc_training_cycles(id) ON DELETE CASCADE,
  champion_id uuid NOT NULL REFERENCES public.ssc_champions(id) ON DELETE CASCADE,
  rule_result boolean NOT NULL,
  status text NOT NULL CHECK (status IN ('certified', 'not_certified')),
  overridden boolean NOT NULL DEFAULT false,
  override_reason text,
  overridden_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  verification_code text NOT NULL UNIQUE
    DEFAULT upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 12)),
  certified_at timestamptz,
  evaluated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (NOT overridden OR length(coalesce(override_reason, '')) >= 5)
);

-- Rule helpers -----------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.ssc_cycle_type(p_cycle uuid)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'pg_catalog', 'public'
AS $$ SELECT type FROM ssc_training_cycles WHERE id = p_cycle $$;

CREATE OR REPLACE FUNCTION public.ssc_participant_cycle(p_participant uuid)
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'pg_catalog', 'public'
AS $$ SELECT cycle_id FROM ssc_training_participants WHERE id = p_participant $$;

CREATE OR REPLACE FUNCTION public.ssc_participant_champion(p_participant uuid)
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'pg_catalog', 'public'
AS $$ SELECT champion_id FROM ssc_training_participants WHERE id = p_participant $$;

-- Who may manage a cycle's records: coordinators; programme officers for leadership cycles.
CREATE OR REPLACE FUNCTION public.ssc_can_manage_cycle(p_cycle uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'pg_catalog', 'public'
AS $$
  SELECT ssc_is_coordinator()
      OR (ssc_is_programme_officer() AND ssc_cycle_type(p_cycle) = 'advanced_leadership')
$$;

-- Who may read a champion's training records.
CREATE OR REPLACE FUNCTION public.ssc_can_read_champion(p_champion uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'pg_catalog', 'public'
AS $$
  SELECT ssc_is_coordinator() OR ssc_is_programme_officer()
      OR ssc_is_supervisor_of(ssc_champion_org(p_champion))
      OR p_champion = ssc_my_champion_id()
$$;

DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['ssc_cycle_type(uuid)', 'ssc_participant_cycle(uuid)', 'ssc_participant_champion(uuid)',
                           'ssc_can_manage_cycle(uuid)', 'ssc_can_read_champion(uuid)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM PUBLIC, anon', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s TO authenticated, service_role', f);
  END LOOP;
END
$$;

-- Policies ---------------------------------------------------------------------
ALTER TABLE public.ssc_cohorts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ssc_champions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ssc_training_cycles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ssc_training_applications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ssc_training_participants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ssc_training_attendance ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ssc_assessments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ssc_certifications ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Detail users read cohorts" ON public.ssc_cohorts FOR SELECT TO authenticated
  USING (public.ssc_is_detail_user());
CREATE POLICY "Coordinators manage cohorts" ON public.ssc_cohorts FOR ALL TO authenticated
  USING (public.ssc_is_coordinator()) WITH CHECK (public.ssc_is_coordinator());

CREATE POLICY "Read champions in scope" ON public.ssc_champions FOR SELECT TO authenticated
  USING (public.ssc_can_read_champion(id));
CREATE POLICY "Coordinators and supervisors add champions" ON public.ssc_champions FOR INSERT TO authenticated
  WITH CHECK (public.ssc_is_coordinator() OR public.ssc_is_supervisor_of(organisation_id));
CREATE POLICY "Coordinators and supervisors edit champions" ON public.ssc_champions FOR UPDATE TO authenticated
  USING (public.ssc_is_coordinator() OR public.ssc_is_supervisor_of(organisation_id))
  WITH CHECK (public.ssc_is_coordinator() OR public.ssc_is_supervisor_of(organisation_id));

CREATE POLICY "Detail users read cycles" ON public.ssc_training_cycles FOR SELECT TO authenticated
  USING (public.ssc_is_detail_user());
CREATE POLICY "Coordinators add cycles; programme officers add leadership cycles" ON public.ssc_training_cycles
  FOR INSERT TO authenticated
  WITH CHECK (public.ssc_is_coordinator() OR (public.ssc_is_programme_officer() AND type = 'advanced_leadership'));
CREATE POLICY "Cycle managers edit cycles" ON public.ssc_training_cycles FOR UPDATE TO authenticated
  USING (public.ssc_can_manage_cycle(id))
  WITH CHECK (public.ssc_is_coordinator() OR (public.ssc_is_programme_officer() AND type = 'advanced_leadership'));

CREATE POLICY "Read applications in scope" ON public.ssc_training_applications FOR SELECT TO authenticated
  USING (public.ssc_can_manage_cycle(cycle_id) OR public.ssc_can_read_champion(champion_id));
CREATE POLICY "Champions and supervisors apply" ON public.ssc_training_applications FOR INSERT TO authenticated
  WITH CHECK (status = 'applied' AND (champion_id = public.ssc_my_champion_id()
              OR public.ssc_is_supervisor_of(public.ssc_champion_org(champion_id))
              OR public.ssc_can_manage_cycle(cycle_id)));
CREATE POLICY "Cycle managers shortlist" ON public.ssc_training_applications FOR UPDATE TO authenticated
  USING (public.ssc_can_manage_cycle(cycle_id)) WITH CHECK (public.ssc_can_manage_cycle(cycle_id));

CREATE POLICY "Read participants in scope" ON public.ssc_training_participants FOR SELECT TO authenticated
  USING (public.ssc_can_manage_cycle(cycle_id) OR public.ssc_can_read_champion(champion_id));
CREATE POLICY "Cycle managers enrol participants" ON public.ssc_training_participants FOR INSERT TO authenticated
  WITH CHECK (public.ssc_can_manage_cycle(cycle_id));
CREATE POLICY "Cycle managers remove participants" ON public.ssc_training_participants FOR DELETE TO authenticated
  USING (public.ssc_can_manage_cycle(cycle_id));

CREATE POLICY "Read attendance in scope" ON public.ssc_training_attendance FOR SELECT TO authenticated
  USING (public.ssc_can_manage_cycle(public.ssc_participant_cycle(participant_id))
         OR public.ssc_can_read_champion(public.ssc_participant_champion(participant_id)));
CREATE POLICY "Cycle managers record attendance" ON public.ssc_training_attendance FOR ALL TO authenticated
  USING (public.ssc_can_manage_cycle(public.ssc_participant_cycle(participant_id)))
  WITH CHECK (public.ssc_can_manage_cycle(public.ssc_participant_cycle(participant_id)));

CREATE POLICY "Read assessments in scope" ON public.ssc_assessments FOR SELECT TO authenticated
  USING (public.ssc_can_manage_cycle(public.ssc_participant_cycle(participant_id))
         OR public.ssc_can_read_champion(public.ssc_participant_champion(participant_id)));
CREATE POLICY "Cycle managers record assessments" ON public.ssc_assessments FOR ALL TO authenticated
  USING (public.ssc_can_manage_cycle(public.ssc_participant_cycle(participant_id)))
  WITH CHECK (public.ssc_can_manage_cycle(public.ssc_participant_cycle(participant_id)));

CREATE POLICY "Read certifications in scope" ON public.ssc_certifications FOR SELECT TO authenticated
  USING (public.ssc_can_manage_cycle(cycle_id) OR public.ssc_can_read_champion(champion_id));
-- No write policies on certifications: only the functions below write them.

REVOKE ALL ON public.ssc_cohorts, public.ssc_champions, public.ssc_training_cycles,
  public.ssc_training_applications, public.ssc_training_participants, public.ssc_training_attendance,
  public.ssc_assessments, public.ssc_certifications FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.ssc_cohorts, public.ssc_training_attendance, public.ssc_assessments TO authenticated;
GRANT SELECT, INSERT, UPDATE ON public.ssc_champions, public.ssc_training_cycles, public.ssc_training_applications TO authenticated;
GRANT SELECT, INSERT, DELETE ON public.ssc_training_participants TO authenticated;
GRANT SELECT ON public.ssc_certifications TO authenticated;
GRANT SELECT ON public.ssc_cohorts, public.ssc_champions, public.ssc_training_cycles, public.ssc_training_participants,
  public.ssc_training_attendance, public.ssc_assessments, public.ssc_certifications TO service_role;
GRANT UPDATE (active, last_activity_at) ON public.ssc_champions TO service_role;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['ssc_cohorts', 'ssc_champions', 'ssc_training_cycles', 'ssc_training_applications',
                           'ssc_training_participants', 'ssc_training_attendance', 'ssc_assessments', 'ssc_certifications'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS %I ON public.%I', t || '_audit', t);
    EXECUTE format('CREATE TRIGGER %I AFTER INSERT OR UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.core_audit_row_change(''sawasawa'')', t || '_audit', t);
  END LOOP;
END
$$;

-- Certification ------------------------------------------------------------------

-- Pure rule, kept separate so it is easy to read and to test.
CREATE OR REPLACE FUNCTION public.ssc_certification_rule(p_participant uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $$
  SELECT
    -- attended every day of the cycle
    (SELECT count(*) FROM ssc_training_attendance a
      WHERE a.participant_id = p.id AND a.present AND a.day BETWEEN c.start_date AND c.end_date)
      = (c.end_date - c.start_date + 1)
    -- and passed the assessment
    AND coalesce((SELECT s.score >= c.pass_mark FROM ssc_assessments s WHERE s.participant_id = p.id), false)
  FROM ssc_training_participants p
  JOIN ssc_training_cycles c ON c.id = p.cycle_id
  WHERE p.id = p_participant
$$;

-- Applies the rule to every participant of a cycle. Overridden results are kept.
CREATE OR REPLACE FUNCTION public.ssc_evaluate_certification(p_cycle uuid)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $$
DECLARE
  v_type text := ssc_cycle_type(p_cycle);
  v_count integer := 0;
  r record;
  v_pass boolean;
BEGIN
  IF NOT ssc_can_manage_cycle(p_cycle) THEN
    RAISE EXCEPTION 'Only coordinators can evaluate certification' USING ERRCODE = '42501';
  END IF;
  FOR r IN SELECT id, champion_id FROM ssc_training_participants WHERE cycle_id = p_cycle LOOP
    v_pass := coalesce(ssc_certification_rule(r.id), false);
    INSERT INTO ssc_certifications (participant_id, cycle_id, champion_id, rule_result, status, certified_at)
    VALUES (r.id, p_cycle, r.champion_id, v_pass,
            CASE WHEN v_pass THEN 'certified' ELSE 'not_certified' END,
            CASE WHEN v_pass THEN now() END)
    ON CONFLICT (participant_id) DO UPDATE
      SET rule_result = EXCLUDED.rule_result,
          status = CASE WHEN ssc_certifications.overridden THEN ssc_certifications.status ELSE EXCLUDED.status END,
          certified_at = CASE WHEN ssc_certifications.overridden THEN ssc_certifications.certified_at
                              WHEN EXCLUDED.status = 'certified' THEN coalesce(ssc_certifications.certified_at, now())
                              ELSE NULL END,
          evaluated_at = now();
    v_count := v_count + 1;
  END LOOP;

  IF v_type = 'initial' THEN
    UPDATE ssc_champions ch SET certification_status = c.status
    FROM ssc_certifications c
    WHERE c.cycle_id = p_cycle AND c.champion_id = ch.id
      AND ch.certification_status IS DISTINCT FROM c.status
      -- certified in any initial cycle stays certified
      AND NOT (ch.certification_status = 'certified' AND c.status = 'not_certified');
  END IF;
  RETURN v_count;
END;
$$;

CREATE OR REPLACE FUNCTION public.ssc_override_certification(p_certification uuid, p_status text, p_reason text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $$
DECLARE
  v_cert ssc_certifications%ROWTYPE;
BEGIN
  IF NOT ssc_is_coordinator() THEN
    RAISE EXCEPTION 'Only coordinators can override certification' USING ERRCODE = '42501';
  END IF;
  IF p_status NOT IN ('certified', 'not_certified') THEN
    RAISE EXCEPTION 'Unknown status %', p_status;
  END IF;
  IF length(coalesce(trim(p_reason), '')) < 5 THEN
    RAISE EXCEPTION 'An override needs a reason';
  END IF;
  SELECT * INTO v_cert FROM ssc_certifications WHERE id = p_certification;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'No certification %', p_certification;
  END IF;

  UPDATE ssc_certifications
  SET status = p_status, overridden = true, override_reason = trim(p_reason), overridden_by = auth.uid(),
      certified_at = CASE WHEN p_status = 'certified' THEN coalesce(certified_at, now()) END
  WHERE id = p_certification;
  -- The row trigger audits the change; this records who and why explicitly too.
  PERFORM core_write_audit('sawasawa', ssc_champion_org(v_cert.champion_id), 'ssc_certification_override',
    p_certification::text, 'update',
    jsonb_build_object('from', v_cert.status, 'to', p_status, 'reason', trim(p_reason)));

  IF ssc_cycle_type(v_cert.cycle_id) = 'initial' THEN
    UPDATE ssc_champions SET certification_status = p_status WHERE id = v_cert.champion_id;
  END IF;
END;
$$;

-- Public certificate check: name, cycle and status only.
CREATE OR REPLACE FUNCTION public.ssc_verify_certificate(p_code text)
RETURNS TABLE (full_name text, cycle_title text, cycle_type text, status text, certified_at timestamptz)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $$
  SELECT ch.full_name, cy.title, cy.type, c.status, c.certified_at
  FROM ssc_certifications c
  JOIN ssc_champions ch ON ch.id = c.champion_id
  JOIN ssc_training_cycles cy ON cy.id = c.cycle_id
  WHERE c.verification_code = upper(trim(p_code))
    AND length(trim(p_code)) = 12
$$;

REVOKE ALL ON FUNCTION public.ssc_certification_rule(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.ssc_evaluate_certification(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.ssc_override_certification(uuid, text, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.ssc_verify_certificate(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.ssc_evaluate_certification(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.ssc_override_certification(uuid, text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.ssc_verify_certificate(text) TO anon, authenticated;

-- Registration review ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.ssc_review_registration(p_request uuid, p_approve boolean, p_note text DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $$
DECLARE
  v_req ssc_registration_requests%ROWTYPE;
  v_email text;
BEGIN
  SELECT * INTO v_req FROM ssc_registration_requests WHERE id = p_request AND status = 'pending';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'No pending request %', p_request;
  END IF;
  IF NOT (ssc_is_supervisor_of(v_req.organisation_id) OR current_user_is_admin()) THEN
    RAISE EXCEPTION 'Only the organisation''s partner supervisor can review this request' USING ERRCODE = '42501';
  END IF;
  IF v_req.user_id = auth.uid() THEN
    RAISE EXCEPTION 'You cannot approve your own request' USING ERRCODE = '42501';
  END IF;

  UPDATE ssc_registration_requests
  SET status = CASE WHEN p_approve THEN 'approved' ELSE 'rejected' END,
      review_note = p_note, reviewed_by = auth.uid(), reviewed_at = now()
  WHERE id = p_request;

  IF p_approve THEN
    INSERT INTO core_user_module_roles (user_id, module, role, organisation_id, source, granted_by)
    SELECT v_req.user_id, 'sawasawa', 'ssc', v_req.organisation_id, 'approval', auth.uid()
    WHERE NOT EXISTS (
      SELECT 1 FROM core_user_module_roles
      WHERE user_id = v_req.user_id AND module = 'sawasawa' AND role = 'ssc'
        AND organisation_id = v_req.organisation_id AND revoked_at IS NULL);

    SELECT email INTO v_email FROM profiles WHERE id = v_req.user_id;
    INSERT INTO ssc_champions (user_id, full_name, email, phone, organisation_id, district_id)
    SELECT v_req.user_id, v_req.full_name, v_email, v_req.phone, v_req.organisation_id, v_req.district_id
    WHERE NOT EXISTS (SELECT 1 FROM ssc_champions WHERE user_id = v_req.user_id)
      AND NOT EXISTS (SELECT 1 FROM ssc_champions WHERE v_email IS NOT NULL AND lower(email) = lower(v_email));
    UPDATE ssc_champions SET user_id = v_req.user_id
    WHERE user_id IS NULL AND v_email IS NOT NULL AND lower(email) = lower(v_email);
  END IF;

  PERFORM core_write_audit('sawasawa', v_req.organisation_id, 'ssc_registration_requests', p_request::text, 'update',
    jsonb_build_object('decision', CASE WHEN p_approve THEN 'approved' ELSE 'rejected' END));
END;
$$;
REVOKE ALL ON FUNCTION public.ssc_review_registration(uuid, boolean, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ssc_review_registration(uuid, boolean, text) TO authenticated;
