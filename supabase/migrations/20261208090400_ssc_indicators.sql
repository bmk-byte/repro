/*
  # Sawa Sawa Champions: the 16 indicators (brief §2.7)

  1. Registers SSC-O1-1 … SSC-O4-6 in core_indicators with frequency,
    disaggregations and source key. Owners are left empty where the MEAL
    framework does not assign one (OPEN QUESTION). No targets or baselines
    are seeded (OPEN QUESTION: the programme has not set them).
  2. Adds indicator type 'sum' (resources mobilised are money, not counts).
  3. ssc_indicator_rows(source, from, to, organisations): the minimal rows
    each source function needs (dates, categories, flags — never names,
    contacts or pseudonyms in clear beyond what the count needs). Service
    role only; called by the `indicators` Edge Function, which aggregates
    them, applies the caller's scope and hides small numbers. Aggregate-only
    roles (M&E officer, viewer) therefore never get rows.
  4. Rollback: delete the SSC-% indicators; drop ssc_indicator_rows; restore
    the type check.
*/

ALTER TABLE public.core_indicators DROP CONSTRAINT IF EXISTS core_indicators_type_check;
ALTER TABLE public.core_indicators ADD CONSTRAINT core_indicators_type_check
  CHECK (type IN ('count', 'percentage', 'ratio', 'average', 'sum'));

INSERT INTO public.core_indicators
  (module, code, name, definition, type, frequency, unit, source_key, allowed_disaggregations, owner)
VALUES
  ('sawasawa', 'SSC-O1-1', 'SSCs trained and certified',
   'Champions certified after an initial training (attended every day and passed the assessment, or certified by coordinator override), by date of certification.',
   'count', 'per_cycle', 'SSCs', 'ssc.certified', ARRAY['country', 'organisation', 'sex'], NULL),
  ('sawasawa', 'SSC-O2-1', 'SRHR violation cases identified and documented',
   'Cases identified in the period that have been documented.',
   'count', 'monthly', 'cases', 'ssc.cases_documented', ARRAY['case_type', 'district', 'organisation'], NULL),
  ('sawasawa', 'SSC-O2-2', 'Survivors receiving rapid legal response within 48h',
   'Survivors (distinct pseudonyms) whose case, identified in the period, had a first response of a counted type within 48 hours of identification. Counted types: setting sawasawa.rr_stop_types (default: all three).',
   'count', 'monthly', 'survivors', 'ssc.rr_within_48h', ARRAY['case_type', 'organisation'], NULL),
  ('sawasawa', 'SSC-O2-3', 'Referrals to health, legal, psychosocial and protection services',
   'Referrals made in the period.',
   'count', 'monthly', 'referrals', 'ssc.referrals', ARRAY['service_type', 'organisation'], NULL),
  ('sawasawa', 'SSC-O2-4', '% cases with complete case management',
   'Of cases identified in the period, the share that are documented, have at least one referral and one follow-up, and are closed or filed.',
   'percentage', 'quarterly', '%', 'ssc.case_completeness', ARRAY['organisation'], NULL),
  ('sawasawa', 'SSC-O2-5', 'Average time from identification to first legal or medical service',
   'Average days from identified_at to first_service_at, for cases identified in the period that received a service. Compared with the baseline.',
   'average', 'annual', 'days', 'ssc.time_to_service', ARRAY['organisation', 'case_type'], NULL),
  ('sawasawa', 'SSC-O3-1', 'Community sensitisation dialogues conducted',
   'Sensitisation sessions held in the period.',
   'count', 'monthly', 'dialogues', 'ssc.sessions', ARRAY['district', 'organisation'], NULL),
  ('sawasawa', 'SSC-O3-2', 'Community members reached',
   'People attending sensitisation sessions in the period (headcounts plus named attendees).',
   'count', 'monthly', 'people', 'ssc.reached', ARRAY['sex', 'age_band'], NULL),
  ('sawasawa', 'SSC-O3-3', 'Coordination meetings held with minutes',
   'Coordination meetings in the period with minutes attached or action points recorded. A meeting appears under each actor type present.',
   'count', 'quarterly', 'meetings', 'ssc.meetings_with_minutes', ARRAY['actor_type'], NULL),
  ('sawasawa', 'SSC-O3-4', '% surveyed community members aware of 3+ services',
   'Of respondents surveyed in the period, the share who correctly named at least three services and could explain how to access them.',
   'percentage', 'annual', '%', 'ssc.survey_awareness', ARRAY['sex', 'age_band', 'district'], NULL),
  ('sawasawa', 'SSC-O4-1', 'SSC entities formally organised or recognised',
   'Entities registered or under MOU at the end of the period.',
   'count', 'annual', 'entities', 'ssc.entities_recognised', ARRAY['status'], NULL),
  ('sawasawa', 'SSC-O4-2', 'SSCs and entities with formal partnerships',
   'SSCs and entities with at least one partnership started by the end of the period.',
   'count', 'annual', 'SSCs/entities', 'ssc.partnerships', ARRAY['counterpart_type'], NULL),
  ('sawasawa', 'SSC-O4-3', 'SSCs completing leadership or advanced training',
   'Champions who completed (attended every day and passed) an advanced leadership training in the period.',
   'count', 'annual', 'SSCs', 'ssc.leadership_completed', ARRAY['country'], NULL),
  ('sawasawa', 'SSC-O4-4', '% SSC entities independently coordinating RJ activities',
   'Of entities existing at the end of the period, the share that ran at least one session or meeting in the period without programme financial or technical support.',
   'percentage', 'annual', '%', 'ssc.entities_independent', ARRAY[]::text[], NULL),
  ('sawasawa', 'SSC-O4-5', 'Resources mobilised locally beyond core funding',
   'Total value (UGX) of cash and in-kind resources received in the period from outside core funding. Records in other currencies count once their UGX value is entered.',
   'sum', 'annual', 'UGX', 'ssc.resources_local', ARRAY['type'], NULL),
  ('sawasawa', 'SSC-O4-6', 'SSC retention rate',
   'Of certified champions, the share active at the end of the period (logged a case, session or meeting within the retention window, default 90 days).',
   'percentage', 'annual', '%', 'ssc.retention', ARRAY['organisation', 'cohort'], NULL)
ON CONFLICT (code) DO NOTHING;

CREATE OR REPLACE FUNCTION public.ssc_indicator_rows(p_source text, p_from date, p_to date, p_orgs uuid[] DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $$
DECLARE
  v_start timestamptz := p_from::timestamptz;
  v_end timestamptz := (p_to + 1)::timestamptz;   -- exclusive
  v_window interval := make_interval(days => coalesce((ssc_setting('retention_window_days') #>> '{}')::int, 90));
  v jsonb;
BEGIN
  IF p_to < p_from OR p_to - p_from > 366 * 5 THEN
    RAISE EXCEPTION 'Invalid period';
  END IF;

  IF p_source = 'ssc.certified' OR p_source = 'ssc.leadership_completed' THEN
    SELECT jsonb_agg(jsonb_build_object(
      'date', c.certified_at, 'champion_id', ch.id,
      'organisation_id', ch.organisation_id, 'organisation', o.name,
      'country_id', coalesce(ch.country_id, cy.country_id), 'country', co.name, 'sex', ch.sex))
    INTO v
    FROM ssc_certifications c
    JOIN ssc_training_cycles cy ON cy.id = c.cycle_id
    JOIN ssc_champions ch ON ch.id = c.champion_id
    JOIN core_organisations o ON o.id = ch.organisation_id
    LEFT JOIN countries co ON co.id = coalesce(ch.country_id, cy.country_id)
    WHERE c.status = 'certified' AND c.certified_at >= v_start AND c.certified_at < v_end
      AND cy.type = CASE WHEN p_source = 'ssc.certified' THEN 'initial' ELSE 'advanced_leadership' END
      AND (p_orgs IS NULL OR ch.organisation_id = ANY (p_orgs));

  ELSIF p_source IN ('ssc.cases_documented', 'ssc.rr_within_48h', 'ssc.case_completeness', 'ssc.time_to_service') THEN
    SELECT jsonb_agg(jsonb_build_object(
      'date', c.identified_at,
      'organisation_id', c.organisation_id, 'organisation', o.name,
      'case_type', t.code, 'case_type_label', t.label,
      'district_id', c.district_id, 'district', d.name,
      'documented', c.documented_at IS NOT NULL,
      -- a per-case stand-in for the survivor, so survivors are counted once,
      -- without the pseudonym itself leaving the database
      'survivor_key', md5(c.survivor_pseudonym_id),
      'within_48h', ssc_rr_stopped(c.first_response_at, c.first_response_type)
                    AND c.first_response_at - c.identified_at <= interval '48 hours',
      'complete', cc.complete,
      'days_to_service', CASE WHEN c.first_service_at IS NOT NULL
                              THEN round((extract(epoch FROM c.first_service_at - c.identified_at) / 86400)::numeric, 2) END))
    INTO v
    FROM ssc_cases c
    JOIN core_organisations o ON o.id = c.organisation_id
    JOIN ssc_case_types t ON t.id = c.case_type_id
    LEFT JOIN core_districts d ON d.id = c.district_id
    JOIN ssc_case_completeness cc ON cc.case_id = c.id
    WHERE c.identified_at >= v_start AND c.identified_at < v_end
      AND (p_orgs IS NULL OR c.organisation_id = ANY (p_orgs));

  ELSIF p_source = 'ssc.referrals' THEN
    SELECT jsonb_agg(jsonb_build_object(
      'date', r.referral_date, 'service_type', r.service_type,
      'organisation_id', c.organisation_id, 'organisation', o.name))
    INTO v
    FROM ssc_referrals r
    JOIN ssc_cases c ON c.id = r.case_id
    JOIN core_organisations o ON o.id = c.organisation_id
    WHERE r.referral_date BETWEEN p_from AND p_to
      AND (p_orgs IS NULL OR c.organisation_id = ANY (p_orgs));

  ELSIF p_source = 'ssc.sessions' THEN
    SELECT jsonb_agg(jsonb_build_object(
      'date', s.session_date, 'district_id', s.district_id, 'district', d.name,
      'organisation_id', s.organisation_id, 'organisation', o.name))
    INTO v
    FROM ssc_sessions s
    JOIN core_organisations o ON o.id = s.organisation_id
    LEFT JOIN core_districts d ON d.id = s.district_id
    WHERE s.session_date BETWEEN p_from AND p_to
      AND (p_orgs IS NULL OR s.organisation_id = ANY (p_orgs));

  ELSIF p_source = 'ssc.reached' THEN
    SELECT jsonb_agg(x) INTO v FROM (
      SELECT jsonb_build_object('date', s.session_date, 'sex', h.sex, 'age_band', h.age_band, 'n', h.count) AS x
      FROM ssc_session_headcounts h JOIN ssc_sessions s ON s.id = h.session_id
      WHERE s.attendance_mode = 'headcount' AND s.session_date BETWEEN p_from AND p_to
        AND (p_orgs IS NULL OR s.organisation_id = ANY (p_orgs)) AND h.count > 0
      UNION ALL
      SELECT jsonb_build_object('date', s.session_date, 'sex', a.sex, 'age_band', a.age_band, 'n', 1)
      FROM ssc_session_attendees a JOIN ssc_sessions s ON s.id = a.session_id
      WHERE s.attendance_mode = 'named' AND s.session_date BETWEEN p_from AND p_to
        AND (p_orgs IS NULL OR s.organisation_id = ANY (p_orgs))
    ) q;

  ELSIF p_source = 'ssc.meetings_with_minutes' THEN
    SELECT jsonb_agg(jsonb_build_object(
      'date', m.meeting_date, 'actor_types', to_jsonb(m.actor_types),
      'organisation_id', m.organisation_id))
    INTO v
    FROM ssc_meetings m
    WHERE m.meeting_date BETWEEN p_from AND p_to
      AND (p_orgs IS NULL OR m.organisation_id = ANY (p_orgs))
      AND (length(trim(coalesce(m.action_points, ''))) > 0
           OR EXISTS (SELECT 1 FROM core_files f WHERE f.module = 'sawasawa' AND f.entity_type = 'meeting'
                      AND f.entity_id = m.id::text AND f.status = 'ready'));

  ELSIF p_source = 'ssc.survey_awareness' THEN
    SELECT jsonb_agg(jsonb_build_object(
      'date', s.survey_date, 'sex', s.respondent_sex, 'age_band', s.respondent_age_band,
      'district_id', s.district_id, 'district', d.name, 'passed', s.passed))
    INTO v
    FROM ssc_surveys s LEFT JOIN core_districts d ON d.id = s.district_id
    WHERE s.survey_date BETWEEN p_from AND p_to
      AND (p_orgs IS NULL OR s.organisation_id = ANY (p_orgs));

  ELSIF p_source = 'ssc.entities_recognised' THEN
    SELECT jsonb_agg(jsonb_build_object('date', e.status_since, 'status', e.status, 'organisation_id', e.organisation_id))
    INTO v
    FROM ssc_entities e
    WHERE e.status IN ('registered', 'under_mou') AND e.status_since <= p_to
      AND (p_orgs IS NULL OR e.organisation_id = ANY (p_orgs));

  ELSIF p_source = 'ssc.partnerships' THEN
    SELECT jsonb_agg(jsonb_build_object(
      'date', p.start_date, 'holder', coalesce(p.entity_id, p.champion_id),
      'counterpart_type', p.counterpart_type, 'organisation_id', p.organisation_id))
    INTO v
    FROM ssc_partnerships p
    WHERE p.start_date <= p_to AND (p_orgs IS NULL OR p.organisation_id = ANY (p_orgs));

  ELSIF p_source = 'ssc.entities_independent' THEN
    SELECT jsonb_agg(jsonb_build_object(
      'date', p_to, 'entity_id', e.id, 'organisation_id', e.organisation_id,
      'independent',
        EXISTS (SELECT 1 FROM ssc_sessions s WHERE s.entity_id = e.id AND s.independent_activity
                AND s.session_date BETWEEN p_from AND p_to)
        OR EXISTS (SELECT 1 FROM ssc_meetings m WHERE m.entity_id = e.id AND m.independent_activity
                   AND m.meeting_date BETWEEN p_from AND p_to)))
    INTO v
    FROM ssc_entities e
    WHERE e.created_at < v_end AND (p_orgs IS NULL OR e.organisation_id = ANY (p_orgs));

  ELSIF p_source = 'ssc.resources_local' THEN
    SELECT jsonb_agg(jsonb_build_object('date', r.received_on, 'type', r.type, 'amount_ugx', r.amount_ugx,
                                        'organisation_id', r.organisation_id))
    INTO v
    FROM ssc_resource_mobilisations r
    WHERE r.outside_core_funding AND r.received_on BETWEEN p_from AND p_to AND r.amount_ugx IS NOT NULL
      AND (p_orgs IS NULL OR r.organisation_id = ANY (p_orgs));

  ELSIF p_source = 'ssc.retention' THEN
    WITH activity AS (
      SELECT handling_champion_id AS champion_id, created_at AS at FROM ssc_cases
      UNION ALL SELECT created_by_champion_id, created_at FROM ssc_sessions WHERE created_by_champion_id IS NOT NULL
      UNION ALL SELECT f.champion_id, s.created_at FROM ssc_session_facilitators f JOIN ssc_sessions s ON s.id = f.session_id
      UNION ALL SELECT created_by_champion_id, created_at FROM ssc_meetings WHERE created_by_champion_id IS NOT NULL
    )
    SELECT jsonb_agg(jsonb_build_object(
      'date', p_to, 'champion_id', ch.id,
      'organisation_id', ch.organisation_id, 'organisation', o.name,
      'cohort_id', ch.cohort_id, 'cohort', coh.name,
      'active', EXISTS (SELECT 1 FROM activity a WHERE a.champion_id = ch.id
                        AND a.at < v_end AND a.at >= v_end - v_window)))
    INTO v
    FROM ssc_champions ch
    JOIN core_organisations o ON o.id = ch.organisation_id
    LEFT JOIN ssc_cohorts coh ON coh.id = ch.cohort_id
    WHERE ch.certification_status = 'certified' AND ch.created_at < v_end
      AND (p_orgs IS NULL OR ch.organisation_id = ANY (p_orgs));

  ELSE
    RAISE EXCEPTION 'Unknown indicator source %', p_source;
  END IF;

  RETURN coalesce(v, '[]'::jsonb);
END;
$$;
REVOKE ALL ON FUNCTION public.ssc_indicator_rows(text, date, date, uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ssc_indicator_rows(text, date, date, uuid[]) TO service_role;
