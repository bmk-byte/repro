/*
  # Sawa Sawa Champions: engagement, sustainability, coordination (brief §2.4–2.6)

  1. Community engagement
    - ssc_dialogue_guides: the approved list sessions choose from.
    - ssc_sessions (sensitisation dialogues): date, district, location,
      facilitating SSCs, dialogue guide, notes. Attendance is EITHER a
      headcount by sex × age band (ssc_session_headcounts) OR a named list
      (ssc_session_attendees).
    - ssc_meetings (coordination meetings): convening organisation, actor
      types present, action points; minutes are uploaded with the file
      component (entity type 'meeting'). Only meetings with minutes or action
      points count toward SSC-O3-3.
    - ssc_surveys (awareness survey, anonymous): respondent sex, age band,
      district, services named (provider or free text, each marked correct
      or not) and whether they can explain access. Passes with ≥3 correct
      services AND can explain access (generated column).
  2. Sustainability: ssc_entities, ssc_partnerships, ssc_resource_mobilisations;
    `independent_activity` flag on sessions and meetings.
  3. Coordination: ssc_implementation_plans (+ ssc_plan_events, logged by
    trigger; coordinator approves or returns via ssc_review_plan) and
    ssc_workplan_activities (Aug 2026 – Jul 2027 placeholders).
  4. Attachments: core_file_access now applies Sawa Sawa rules per entity
    type (meeting, entity, partnership, plan, workplan_activity, case).
    Case documents follow survivor rules: handling SSC and supervisor only.
  5. Retention: ssc_recalculate_retention(now), run nightly by the scheduler.
  6. M&E officers' "audits": ssc_activity_log returns who did what and when
    in Sawa Sawa, without the changed values.
  7. Rollback: drop the tables and functions created here; restore
    core_file_access from 20261207100300_core_files.sql.
*/

CREATE TABLE IF NOT EXISTS public.ssc_dialogue_guides (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title text NOT NULL UNIQUE,
  version text,
  approved boolean NOT NULL DEFAULT false,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.ssc_entities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (length(name) BETWEEN 2 AND 200),
  organisation_id uuid NOT NULL REFERENCES public.core_organisations(id) ON DELETE RESTRICT,
  district_id uuid REFERENCES public.core_districts(id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'informal' CHECK (status IN ('informal', 'registered', 'under_mou')),
  status_since date NOT NULL DEFAULT current_date,
  formed_on date,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.ssc_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organisation_id uuid NOT NULL REFERENCES public.core_organisations(id) ON DELETE RESTRICT,
  session_date date NOT NULL CHECK (session_date <= current_date + 1),
  district_id uuid REFERENCES public.core_districts(id) ON DELETE SET NULL,
  location text CHECK (length(location) <= 200),
  dialogue_guide_id uuid REFERENCES public.ssc_dialogue_guides(id) ON DELETE RESTRICT,
  notes text CHECK (length(notes) <= 2000),
  attendance_mode text NOT NULL DEFAULT 'headcount' CHECK (attendance_mode IN ('headcount', 'named')),
  entity_id uuid REFERENCES public.ssc_entities(id) ON DELETE SET NULL,
  independent_activity boolean NOT NULL DEFAULT false,
  created_by_champion_id uuid REFERENCES public.ssc_champions(id) ON DELETE SET NULL
    DEFAULT public.ssc_my_champion_id(),
  created_by uuid DEFAULT auth.uid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.ssc_session_facilitators (
  session_id uuid NOT NULL REFERENCES public.ssc_sessions(id) ON DELETE CASCADE,
  champion_id uuid NOT NULL REFERENCES public.ssc_champions(id) ON DELETE CASCADE,
  PRIMARY KEY (session_id, champion_id)
);

CREATE TABLE IF NOT EXISTS public.ssc_session_headcounts (
  session_id uuid NOT NULL REFERENCES public.ssc_sessions(id) ON DELETE CASCADE,
  sex text NOT NULL CHECK (sex IN ('female', 'male', 'intersex', 'not_stated')),
  age_band text NOT NULL CHECK (age_band IN ('under_15', '15_19', '20_24', '25_49', '50_plus', 'not_stated')),
  count int NOT NULL CHECK (count BETWEEN 0 AND 10000),
  PRIMARY KEY (session_id, sex, age_band)
);

CREATE TABLE IF NOT EXISTS public.ssc_session_attendees (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id uuid NOT NULL REFERENCES public.ssc_sessions(id) ON DELETE CASCADE,
  full_name text NOT NULL CHECK (length(full_name) BETWEEN 1 AND 200),
  sex text NOT NULL CHECK (sex IN ('female', 'male', 'intersex', 'not_stated')),
  age_band text NOT NULL CHECK (age_band IN ('under_15', '15_19', '20_24', '25_49', '50_plus', 'not_stated'))
);

CREATE TABLE IF NOT EXISTS public.ssc_meetings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organisation_id uuid NOT NULL REFERENCES public.core_organisations(id) ON DELETE RESTRICT,
  meeting_date date NOT NULL CHECK (meeting_date <= current_date + 1),
  district_id uuid REFERENCES public.core_districts(id) ON DELETE SET NULL,
  title text CHECK (length(title) <= 200),
  actor_types text[] NOT NULL DEFAULT '{}'
    CHECK (actor_types <@ ARRAY['local_government', 'health_workers', 'justice_actors', 'community_representatives']::text[]),
  action_points text CHECK (length(action_points) <= 4000),
  entity_id uuid REFERENCES public.ssc_entities(id) ON DELETE SET NULL,
  independent_activity boolean NOT NULL DEFAULT false,
  created_by_champion_id uuid REFERENCES public.ssc_champions(id) ON DELETE SET NULL
    DEFAULT public.ssc_my_champion_id(),
  created_by uuid DEFAULT auth.uid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.ssc_surveys (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organisation_id uuid NOT NULL REFERENCES public.core_organisations(id) ON DELETE RESTRICT,
  survey_date date NOT NULL CHECK (survey_date <= current_date + 1),
  district_id uuid REFERENCES public.core_districts(id) ON DELETE SET NULL,
  respondent_sex text NOT NULL CHECK (respondent_sex IN ('female', 'male', 'intersex', 'not_stated')),
  respondent_age_band text NOT NULL CHECK (respondent_age_band IN ('under_15', '15_19', '20_24', '25_49', '50_plus', 'not_stated')),
  -- [{ "provider_id": uuid | null, "name": text | null, "correct": bool }]
  services jsonb NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(services) = 'array' AND jsonb_array_length(services) <= 20),
  can_explain_access boolean NOT NULL DEFAULT false,
  passed boolean GENERATED ALWAYS AS (
    jsonb_array_length(jsonb_path_query_array(services, '$[*] ? (@.correct == true)')) >= 3
    AND can_explain_access
  ) STORED,
  created_by_champion_id uuid REFERENCES public.ssc_champions(id) ON DELETE SET NULL
    DEFAULT public.ssc_my_champion_id(),
  created_by uuid DEFAULT auth.uid(),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.ssc_partnerships (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organisation_id uuid NOT NULL REFERENCES public.core_organisations(id) ON DELETE RESTRICT,
  entity_id uuid REFERENCES public.ssc_entities(id) ON DELETE CASCADE,
  champion_id uuid REFERENCES public.ssc_champions(id) ON DELETE CASCADE,
  counterpart text NOT NULL CHECK (length(counterpart) BETWEEN 2 AND 200),
  counterpart_type text NOT NULL CHECK (counterpart_type IN
    ('local_government', 'health_facility', 'justice_sector', 'cso_ngo', 'community_leaders', 'private_sector', 'other')),
  partnership_type text NOT NULL CHECK (length(partnership_type) BETWEEN 2 AND 100),
  start_date date NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((entity_id IS NULL) <> (champion_id IS NULL))
);

CREATE TABLE IF NOT EXISTS public.ssc_resource_mobilisations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organisation_id uuid NOT NULL REFERENCES public.core_organisations(id) ON DELETE RESTRICT,
  entity_id uuid NOT NULL REFERENCES public.ssc_entities(id) ON DELETE CASCADE,
  received_on date NOT NULL,
  type text NOT NULL CHECK (type IN ('cash', 'in_kind')),
  amount numeric NOT NULL CHECK (amount > 0),
  currency text NOT NULL DEFAULT 'UGX' CHECK (currency ~ '^[A-Z]{3}$'),
  -- The indicator adds up UGX. For other currencies record the UGX value too.
  amount_ugx numeric CHECK (amount_ugx IS NULL OR amount_ugx > 0),
  source text NOT NULL CHECK (length(source) BETWEEN 2 AND 200),
  outside_core_funding boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.ssc_implementation_plans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organisation_id uuid NOT NULL REFERENCES public.core_organisations(id) ON DELETE RESTRICT,
  title text NOT NULL CHECK (length(title) BETWEEN 2 AND 200),
  period_start date NOT NULL,
  period_end date NOT NULL CHECK (period_end >= period_start),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'submitted', 'approved', 'returned')),
  review_comment text CHECK (length(review_comment) <= 2000),
  submitted_at timestamptz,
  reviewed_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  reviewed_at timestamptz,
  created_by uuid DEFAULT auth.uid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.ssc_plan_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  plan_id uuid NOT NULL REFERENCES public.ssc_implementation_plans(id) ON DELETE CASCADE,
  from_status text,
  to_status text NOT NULL,
  comment text,
  actor uuid DEFAULT auth.uid(),
  at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.ssc_workplan_activities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL UNIQUE,
  title text NOT NULL,
  phase text NOT NULL CHECK (phase IN ('uganda', 'scale_up')),
  country_id uuid REFERENCES public.countries(id) ON DELETE SET NULL,
  owner text,
  due_date date NOT NULL,
  status text NOT NULL DEFAULT 'not_started'
    CHECK (status IN ('not_started', 'in_progress', 'done', 'delayed', 'cancelled')),
  notes text CHECK (length(notes) <= 2000),
  placeholder boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Roadmap placeholders (Aug 2026 – Jul 2027). OPEN QUESTION: replace with
-- the approved workplan; owners left blank on purpose.
INSERT INTO public.ssc_workplan_activities (code, title, phase, due_date, placeholder) VALUES
  ('WP-01', 'Recruit and register pilot SSCs', 'uganda', '2026-08-31', true),
  ('WP-02', 'Deliver initial SSC training (pilot cohort)', 'uganda', '2026-09-30', true),
  ('WP-03', 'Certify pilot cohort and issue certificates', 'uganda', '2026-10-15', true),
  ('WP-04', 'Launch case documentation and 48-hour response', 'uganda', '2026-10-31', true),
  ('WP-05', 'Community sensitisation dialogues begin', 'uganda', '2026-11-30', true),
  ('WP-06', 'First quarterly partner catch-up and data review', 'uganda', '2026-12-31', true),
  ('WP-07', 'Refresher training', 'uganda', '2027-02-28', true),
  ('WP-08', 'Baseline awareness survey', 'uganda', '2027-03-31', true),
  ('WP-09', 'Advanced leadership training', 'uganda', '2027-04-30', true),
  ('WP-10', 'SSC entity formation and recognition', 'uganda', '2027-05-31', true),
  ('WP-11', 'Scale-up readiness assessment (Malawi, Zimbabwe)', 'scale_up', '2027-06-30', true),
  ('WP-12', 'Annual review and endline survey', 'uganda', '2027-07-31', true)
ON CONFLICT (code) DO NOTHING;

-- ---------------------------------------------------------------------------
-- Access helpers
-- ---------------------------------------------------------------------------
-- Field records created by an SSC (sessions, meetings, surveys): the SSC
-- who created or facilitated it, their supervisor, coordinators and
-- programme officers read; the SSC and supervisor write.
CREATE OR REPLACE FUNCTION public.ssc_can_write_field_record(p_org uuid, p_creator uuid, p_session uuid DEFAULT NULL)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'pg_catalog', 'public'
AS $$
  SELECT ssc_is_supervisor_of(p_org)
      OR (ssc_is_ssc_of(p_org) AND ssc_my_champion_id() IS NOT NULL AND (
            p_creator = ssc_my_champion_id()
            OR (p_session IS NOT NULL AND EXISTS (
                  SELECT 1 FROM ssc_session_facilitators f
                  WHERE f.session_id = p_session AND f.champion_id = ssc_my_champion_id()))))
$$;

CREATE OR REPLACE FUNCTION public.ssc_can_read_field_record(p_org uuid, p_creator uuid, p_session uuid DEFAULT NULL)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'pg_catalog', 'public'
AS $$
  SELECT ssc_is_coordinator() OR ssc_is_programme_officer() OR ssc_is_supervisor_of(p_org)
      OR ssc_can_write_field_record(p_org, p_creator, p_session)
$$;

CREATE OR REPLACE FUNCTION public.ssc_session_row_access(p_session uuid, p_write boolean)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'pg_catalog', 'public'
AS $$
  SELECT EXISTS (
    SELECT 1 FROM ssc_sessions s WHERE s.id = p_session AND
      CASE WHEN p_write THEN ssc_can_write_field_record(s.organisation_id, s.created_by_champion_id, s.id)
           ELSE ssc_can_read_field_record(s.organisation_id, s.created_by_champion_id, s.id) END)
$$;

-- Sustainability records: programme officers, coordinators, supervisors write;
-- plus SSCs of the organisation read.
CREATE OR REPLACE FUNCTION public.ssc_can_write_sustainability(p_org uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'pg_catalog', 'public'
AS $$ SELECT ssc_is_programme_officer() OR ssc_is_coordinator() OR ssc_is_supervisor_of(p_org) $$;

CREATE OR REPLACE FUNCTION public.ssc_can_read_sustainability(p_org uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'pg_catalog', 'public'
AS $$ SELECT ssc_can_write_sustainability(p_org) OR ssc_is_ssc_of(p_org) $$;

CREATE OR REPLACE FUNCTION public.ssc_can_read_plan(p_org uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'pg_catalog', 'public'
AS $$ SELECT ssc_is_coordinator() OR ssc_is_programme_officer() OR ssc_is_supervisor_of(p_org) $$;

DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['ssc_can_read_field_record(uuid, uuid, uuid)', 'ssc_can_write_field_record(uuid, uuid, uuid)',
                           'ssc_session_row_access(uuid, boolean)', 'ssc_can_write_sustainability(uuid)',
                           'ssc_can_read_sustainability(uuid)', 'ssc_can_read_plan(uuid)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM PUBLIC, anon', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s TO authenticated, service_role', f);
  END LOOP;
END
$$;

-- A record's organisation must match the entity / champion it refers to.
CREATE OR REPLACE FUNCTION public.ssc_check_related_org()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $$
DECLARE
  v_entity uuid := CASE WHEN TG_TABLE_NAME IN ('ssc_sessions', 'ssc_meetings', 'ssc_partnerships', 'ssc_resource_mobilisations')
                        THEN (to_jsonb(NEW) ->> 'entity_id')::uuid END;
  v_champion uuid := CASE WHEN TG_TABLE_NAME = 'ssc_partnerships' THEN (to_jsonb(NEW) ->> 'champion_id')::uuid END;
BEGIN
  IF v_entity IS NOT NULL AND (SELECT organisation_id FROM ssc_entities WHERE id = v_entity) <> NEW.organisation_id THEN
    RAISE EXCEPTION 'The entity belongs to another organisation';
  END IF;
  IF v_champion IS NOT NULL AND ssc_champion_org(v_champion) <> NEW.organisation_id THEN
    RAISE EXCEPTION 'The champion belongs to another organisation';
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.organisation_id <> OLD.organisation_id THEN
    RAISE EXCEPTION 'The organisation of a record cannot change';
  END IF;
  -- Nested, not AND-ed: PL/pgSQL would still resolve NEW.currency on tables
  -- that have no such column.
  IF TG_TABLE_NAME = 'ssc_resource_mobilisations' THEN
    IF to_jsonb(NEW) ->> 'currency' = 'UGX' THEN
      NEW := jsonb_populate_record(NEW, jsonb_build_object('amount_ugx', to_jsonb(NEW) -> 'amount'));
    END IF;
  END IF;
  IF TG_OP = 'UPDATE' AND TG_TABLE_NAME <> 'ssc_surveys' THEN
    NEW := jsonb_populate_record(NEW, jsonb_build_object('updated_at', now()));
  END IF;
  RETURN NEW;
END;
$$;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['ssc_sessions', 'ssc_meetings', 'ssc_surveys', 'ssc_partnerships',
                           'ssc_resource_mobilisations', 'ssc_entities', 'ssc_implementation_plans'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS %I ON public.%I', t || '_check_org', t);
    EXECUTE format('CREATE TRIGGER %I BEFORE INSERT OR UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.ssc_check_related_org()', t || '_check_org', t);
  END LOOP;
END
$$;

-- Facilitators must belong to the session's organisation.
CREATE OR REPLACE FUNCTION public.ssc_check_facilitator()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog', 'public'
AS $$
BEGIN
  IF ssc_champion_org(NEW.champion_id) <> (SELECT organisation_id FROM ssc_sessions WHERE id = NEW.session_id) THEN
    RAISE EXCEPTION 'Facilitators must belong to the session''s organisation';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS ssc_session_facilitators_check ON public.ssc_session_facilitators;
CREATE TRIGGER ssc_session_facilitators_check BEFORE INSERT ON public.ssc_session_facilitators
  FOR EACH ROW EXECUTE FUNCTION public.ssc_check_facilitator();

-- ---------------------------------------------------------------------------
-- Policies
-- ---------------------------------------------------------------------------
ALTER TABLE public.ssc_dialogue_guides ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ssc_entities ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ssc_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ssc_session_facilitators ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ssc_session_headcounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ssc_session_attendees ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ssc_meetings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ssc_surveys ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ssc_partnerships ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ssc_resource_mobilisations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ssc_implementation_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ssc_plan_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ssc_workplan_activities ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Detail users read guides" ON public.ssc_dialogue_guides FOR SELECT TO authenticated
  USING (public.ssc_is_detail_user());
CREATE POLICY "Coordinators and programme officers manage guides" ON public.ssc_dialogue_guides FOR ALL TO authenticated
  USING (public.ssc_is_coordinator() OR public.ssc_is_programme_officer())
  WITH CHECK (public.ssc_is_coordinator() OR public.ssc_is_programme_officer());

-- Sessions
CREATE POLICY "Read sessions in scope" ON public.ssc_sessions FOR SELECT TO authenticated
  USING (public.ssc_can_read_field_record(organisation_id, created_by_champion_id, id));
CREATE POLICY "SSCs and supervisors record sessions" ON public.ssc_sessions FOR INSERT TO authenticated
  WITH CHECK (public.ssc_can_write_field_record(organisation_id, created_by_champion_id));
CREATE POLICY "SSCs and supervisors edit sessions" ON public.ssc_sessions FOR UPDATE TO authenticated
  USING (public.ssc_can_write_field_record(organisation_id, created_by_champion_id, id))
  WITH CHECK (public.ssc_can_write_field_record(organisation_id, created_by_champion_id, id));

CREATE POLICY "Read facilitators" ON public.ssc_session_facilitators FOR SELECT TO authenticated
  USING (public.ssc_session_row_access(session_id, false));
CREATE POLICY "Write facilitators" ON public.ssc_session_facilitators FOR ALL TO authenticated
  USING (public.ssc_session_row_access(session_id, true)) WITH CHECK (public.ssc_session_row_access(session_id, true));
CREATE POLICY "Read headcounts" ON public.ssc_session_headcounts FOR SELECT TO authenticated
  USING (public.ssc_session_row_access(session_id, false));
CREATE POLICY "Write headcounts" ON public.ssc_session_headcounts FOR ALL TO authenticated
  USING (public.ssc_session_row_access(session_id, true)) WITH CHECK (public.ssc_session_row_access(session_id, true));
CREATE POLICY "Read attendees" ON public.ssc_session_attendees FOR SELECT TO authenticated
  USING (public.ssc_session_row_access(session_id, false));
CREATE POLICY "Write attendees" ON public.ssc_session_attendees FOR ALL TO authenticated
  USING (public.ssc_session_row_access(session_id, true)) WITH CHECK (public.ssc_session_row_access(session_id, true));

-- Meetings: programme officers and coordinators also record them.
CREATE POLICY "Read meetings in scope" ON public.ssc_meetings FOR SELECT TO authenticated
  USING (public.ssc_can_read_field_record(organisation_id, created_by_champion_id));
CREATE POLICY "Record meetings" ON public.ssc_meetings FOR INSERT TO authenticated
  WITH CHECK (public.ssc_is_programme_officer() OR public.ssc_is_coordinator()
              OR public.ssc_can_write_field_record(organisation_id, created_by_champion_id));
CREATE POLICY "Edit meetings" ON public.ssc_meetings FOR UPDATE TO authenticated
  USING (public.ssc_is_programme_officer() OR public.ssc_is_coordinator()
         OR public.ssc_can_write_field_record(organisation_id, created_by_champion_id))
  WITH CHECK (public.ssc_is_programme_officer() OR public.ssc_is_coordinator()
              OR public.ssc_can_write_field_record(organisation_id, created_by_champion_id));

-- Surveys
CREATE POLICY "Read surveys in scope" ON public.ssc_surveys FOR SELECT TO authenticated
  USING (public.ssc_can_read_field_record(organisation_id, created_by_champion_id));
CREATE POLICY "Record surveys" ON public.ssc_surveys FOR INSERT TO authenticated
  WITH CHECK (public.ssc_is_programme_officer() OR public.ssc_is_coordinator()
              OR public.ssc_can_write_field_record(organisation_id, created_by_champion_id));

-- Sustainability
CREATE POLICY "Read entities" ON public.ssc_entities FOR SELECT TO authenticated
  USING (public.ssc_can_read_sustainability(organisation_id));
CREATE POLICY "Write entities" ON public.ssc_entities FOR ALL TO authenticated
  USING (public.ssc_can_write_sustainability(organisation_id)) WITH CHECK (public.ssc_can_write_sustainability(organisation_id));
CREATE POLICY "Read partnerships" ON public.ssc_partnerships FOR SELECT TO authenticated
  USING (public.ssc_can_read_sustainability(organisation_id));
CREATE POLICY "Write partnerships" ON public.ssc_partnerships FOR ALL TO authenticated
  USING (public.ssc_can_write_sustainability(organisation_id)) WITH CHECK (public.ssc_can_write_sustainability(organisation_id));
CREATE POLICY "Read resources" ON public.ssc_resource_mobilisations FOR SELECT TO authenticated
  USING (public.ssc_can_read_sustainability(organisation_id));
CREATE POLICY "Write resources" ON public.ssc_resource_mobilisations FOR ALL TO authenticated
  USING (public.ssc_can_write_sustainability(organisation_id)) WITH CHECK (public.ssc_can_write_sustainability(organisation_id));

-- Plans: supervisors draft and submit; coordinators review through ssc_review_plan.
CREATE POLICY "Read plans" ON public.ssc_implementation_plans FOR SELECT TO authenticated
  USING (public.ssc_can_read_plan(organisation_id));
CREATE POLICY "Supervisors draft plans" ON public.ssc_implementation_plans FOR INSERT TO authenticated
  WITH CHECK (public.ssc_is_supervisor_of(organisation_id) AND status = 'draft');
CREATE POLICY "Supervisors edit and submit their plans" ON public.ssc_implementation_plans FOR UPDATE TO authenticated
  USING (public.ssc_is_supervisor_of(organisation_id) AND status IN ('draft', 'returned'))
  WITH CHECK (public.ssc_is_supervisor_of(organisation_id) AND status IN ('draft', 'returned', 'submitted'));
CREATE POLICY "Read plan events" ON public.ssc_plan_events FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.ssc_implementation_plans p WHERE p.id = plan_id));

CREATE POLICY "Detail users read the workplan" ON public.ssc_workplan_activities FOR SELECT TO authenticated
  USING (public.ssc_is_detail_user());
CREATE POLICY "Coordinators and programme officers update the workplan" ON public.ssc_workplan_activities FOR ALL TO authenticated
  USING (public.ssc_is_coordinator() OR public.ssc_is_programme_officer())
  WITH CHECK (public.ssc_is_coordinator() OR public.ssc_is_programme_officer());

REVOKE ALL ON public.ssc_dialogue_guides, public.ssc_entities, public.ssc_sessions, public.ssc_session_facilitators,
  public.ssc_session_headcounts, public.ssc_session_attendees, public.ssc_meetings, public.ssc_surveys,
  public.ssc_partnerships, public.ssc_resource_mobilisations, public.ssc_implementation_plans,
  public.ssc_plan_events, public.ssc_workplan_activities FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.ssc_dialogue_guides, public.ssc_entities, public.ssc_sessions, public.ssc_meetings,
  public.ssc_partnerships, public.ssc_resource_mobilisations, public.ssc_workplan_activities TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.ssc_session_facilitators, public.ssc_session_headcounts,
  public.ssc_session_attendees TO authenticated;
GRANT SELECT, INSERT ON public.ssc_surveys TO authenticated;
GRANT SELECT, INSERT ON public.ssc_implementation_plans TO authenticated;
GRANT UPDATE (title, period_start, period_end, status) ON public.ssc_implementation_plans TO authenticated;
GRANT SELECT ON public.ssc_plan_events TO authenticated;
GRANT SELECT ON public.ssc_dialogue_guides, public.ssc_entities, public.ssc_sessions, public.ssc_session_facilitators,
  public.ssc_session_headcounts, public.ssc_session_attendees, public.ssc_meetings, public.ssc_surveys,
  public.ssc_partnerships, public.ssc_resource_mobilisations, public.ssc_implementation_plans,
  public.ssc_plan_events, public.ssc_workplan_activities TO service_role;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['ssc_dialogue_guides', 'ssc_entities', 'ssc_sessions', 'ssc_session_facilitators',
                           'ssc_session_headcounts', 'ssc_session_attendees', 'ssc_meetings', 'ssc_surveys',
                           'ssc_partnerships', 'ssc_resource_mobilisations', 'ssc_implementation_plans',
                           'ssc_workplan_activities'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS %I ON public.%I', t || '_audit', t);
    EXECUTE format('CREATE TRIGGER %I AFTER INSERT OR UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.core_audit_row_change(''sawasawa'')', t || '_audit', t);
  END LOOP;
END
$$;

-- ---------------------------------------------------------------------------
-- Plans: submission and review
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.ssc_plan_status_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.status IS DISTINCT FROM OLD.status THEN
    IF NEW.status = 'submitted' THEN
      NEW.submitted_at := now();
    END IF;
    INSERT INTO ssc_plan_events (plan_id, from_status, to_status, comment, actor)
    VALUES (NEW.id, OLD.status, NEW.status, NEW.review_comment, auth.uid());
  ELSIF TG_OP = 'INSERT' THEN
    INSERT INTO ssc_plan_events (plan_id, to_status, actor) VALUES (NEW.id, NEW.status, auth.uid());
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS ssc_plan_status_guard ON public.ssc_implementation_plans;
CREATE TRIGGER ssc_plan_status_guard BEFORE UPDATE ON public.ssc_implementation_plans
  FOR EACH ROW EXECUTE FUNCTION public.ssc_plan_status_guard();
DROP TRIGGER IF EXISTS ssc_plan_created ON public.ssc_implementation_plans;
CREATE TRIGGER ssc_plan_created AFTER INSERT ON public.ssc_implementation_plans
  FOR EACH ROW EXECUTE FUNCTION public.ssc_plan_status_guard();

CREATE OR REPLACE FUNCTION public.ssc_review_plan(p_plan uuid, p_approve boolean, p_comment text DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $$
BEGIN
  IF NOT ssc_is_coordinator() THEN
    RAISE EXCEPTION 'Only coordinators review implementation plans' USING ERRCODE = '42501';
  END IF;
  IF NOT p_approve AND length(coalesce(trim(p_comment), '')) < 5 THEN
    RAISE EXCEPTION 'Say why the plan is being returned';
  END IF;
  UPDATE ssc_implementation_plans
  SET status = CASE WHEN p_approve THEN 'approved' ELSE 'returned' END,
      review_comment = p_comment, reviewed_by = auth.uid(), reviewed_at = now()
  WHERE id = p_plan AND status = 'submitted';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Plan % is not awaiting review', p_plan;
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.ssc_review_plan(uuid, boolean, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ssc_review_plan(uuid, boolean, text) TO authenticated;

-- ---------------------------------------------------------------------------
-- Attachments: Sawa Sawa rules per entity type
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.ssc_file_access(p_entity_type text, p_entity_id text)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $$
DECLARE
  v_id uuid;
BEGIN
  IF p_entity_id !~ '^[0-9a-fA-F-]{36}$' THEN
    RETURN false;
  END IF;
  v_id := p_entity_id::uuid;
  RETURN CASE p_entity_type
    WHEN 'meeting' THEN EXISTS (SELECT 1 FROM ssc_meetings m WHERE m.id = v_id
                                AND (ssc_can_read_field_record(m.organisation_id, m.created_by_champion_id)
                                     OR ssc_is_programme_officer() OR ssc_is_coordinator()))
    WHEN 'entity' THEN EXISTS (SELECT 1 FROM ssc_entities e WHERE e.id = v_id AND ssc_can_read_sustainability(e.organisation_id))
    WHEN 'partnership' THEN EXISTS (SELECT 1 FROM ssc_partnerships p WHERE p.id = v_id AND ssc_can_read_sustainability(p.organisation_id))
    WHEN 'plan' THEN EXISTS (SELECT 1 FROM ssc_implementation_plans p WHERE p.id = v_id AND ssc_can_read_plan(p.organisation_id))
    WHEN 'workplan_activity' THEN ssc_is_detail_user() AND EXISTS (SELECT 1 FROM ssc_workplan_activities w WHERE w.id = v_id)
    -- Case documents may identify the survivor: survivor rules apply.
    WHEN 'case' THEN ssc_can_view_survivor(v_id)
    ELSE false
  END;
END;
$$;
REVOKE ALL ON FUNCTION public.ssc_file_access(text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ssc_file_access(text, text) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.core_file_access(
  p_module text,
  p_organisation_id uuid,
  p_entity_type text,
  p_entity_id text
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $$
  SELECT CASE p_module
    WHEN 'repropulse' THEN core_has_module_role('repropulse', ARRAY['moderator', 'partner_moderator', 'admin'], p_organisation_id)
    WHEN 'scorecard' THEN core_has_module_role('scorecard', ARRAY['editor'], p_organisation_id)
    WHEN 'sawasawa' THEN ssc_file_access(p_entity_type, p_entity_id)
    ELSE false
  END
$$;

-- ---------------------------------------------------------------------------
-- Retention (nightly)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.ssc_recalculate_retention(p_now timestamptz DEFAULT now())
RETURNS TABLE (active_count int, inactive_count int)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $$
DECLARE
  v_window interval := make_interval(days => coalesce((ssc_setting('retention_window_days') #>> '{}')::int, 90));
BEGIN
  WITH activity AS (
    SELECT handling_champion_id AS champion_id, created_at AS at FROM ssc_cases WHERE created_at <= p_now
    UNION ALL
    SELECT created_by_champion_id, created_at FROM ssc_sessions WHERE created_by_champion_id IS NOT NULL AND created_at <= p_now
    UNION ALL
    SELECT f.champion_id, s.created_at FROM ssc_session_facilitators f JOIN ssc_sessions s ON s.id = f.session_id WHERE s.created_at <= p_now
    UNION ALL
    SELECT created_by_champion_id, created_at FROM ssc_meetings WHERE created_by_champion_id IS NOT NULL AND created_at <= p_now
  ), latest AS (
    SELECT champion_id, max(at) AS last_at FROM activity GROUP BY champion_id
  )
  UPDATE ssc_champions ch
  SET last_activity_at = l.last_at,
      active = coalesce(l.last_at >= p_now - v_window, false)
  FROM ssc_champions c2
  LEFT JOIN latest l ON l.champion_id = c2.id
  WHERE ch.id = c2.id
    AND (ch.active IS DISTINCT FROM coalesce(l.last_at >= p_now - v_window, false)
         OR ch.last_activity_at IS DISTINCT FROM l.last_at);

  RETURN QUERY SELECT count(*) FILTER (WHERE active)::int, count(*) FILTER (WHERE NOT active)::int FROM ssc_champions;
END;
$$;
REVOKE ALL ON FUNCTION public.ssc_recalculate_retention(timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ssc_recalculate_retention(timestamptz) TO service_role;

-- ---------------------------------------------------------------------------
-- Activity log for M&E officers and coordinators (no changed values)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.ssc_activity_log(p_from timestamptz, p_to timestamptz, p_limit int DEFAULT 200)
RETURNS TABLE (at timestamptz, actor_user_id uuid, organisation_id uuid, entity_type text, action text)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $$
BEGIN
  IF NOT core_has_module_role('sawasawa', ARRAY['me_officer', 'coordinator']) THEN
    RAISE EXCEPTION 'Only M&E officers and coordinators can read the activity log' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
  SELECT l.at, l.actor_user_id, l.organisation_id, l.entity_type, l.action
  FROM core_audit_log l
  WHERE l.module = 'sawasawa' AND l.at BETWEEN p_from AND p_to
    -- survivor reads are visible only to admins
    AND l.entity_type <> 'ssc_survivor'
  ORDER BY l.at DESC
  LIMIT least(greatest(p_limit, 1), 1000);
END;
$$;
REVOKE ALL ON FUNCTION public.ssc_activity_log(timestamptz, timestamptz, int) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ssc_activity_log(timestamptz, timestamptz, int) TO authenticated;
