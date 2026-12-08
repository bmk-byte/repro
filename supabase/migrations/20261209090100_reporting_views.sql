/*
  # Cross-module reporting: monthly counts by module, country and district

  1. What
    - One aggregate view per module, plus a view that stacks them:
        reporting_repropulse_monthly  approved cases, by country and month
        reporting_scorecard_monthly   published scorecards, by country and month
        reporting_sawasawa_monthly    cases identified, dialogue sessions held and
                                      session participants, by country, district
                                      and month
        reporting_monthly_activity    all of the above, one row per
                                      (module, metric, country, district, month)
      Counts only. No row-level data, no names, no free text.
    - reporting_module_activity(from, to, modules): the ONLY way to read
      them. The views are not readable from the API at all.

  2. Who sees what (checked inside the function)
    - Platform admins: every module.
    - RePropulse and scorecard: anyone holding a role in that module (the
      underlying records are already published openly).
    - Sawa Sawa: coordinators, M&E officers, programme officers, and
      viewers not limited to one organisation, i.e. the roles that already
      see Sawa Sawa totals across organisations. SSCs and partner
      supervisors do not: their own dashboards cover their organisation.
    - Nobody gets a module they hold no role in, so the three datasets stay
      isolated.
    - Small numbers: a Sawa Sawa case count of 1 to 4 in a district-month is
      returned as NULL with suppressed = true, for every caller, so a single
      survivor cannot be singled out from the report. Exact figures remain
      on the Sawa Sawa dashboards for the roles entitled to them.
    - Each call is written to core_audit_log as a 'view'.

  3. Risk to existing data: none. New views and a function; nothing
    existing changes. The views are SECURITY INVOKER and no client role may
    select from them, so even a future GRANT mistake would still be subject
    to each table's row-level security.

  4. Rollback
    - DROP FUNCTION reporting_module_activity(date, date, text[]);
      DROP VIEW reporting_monthly_activity, reporting_sawasawa_monthly,
                reporting_scorecard_monthly, reporting_repropulse_monthly;
*/

CREATE OR REPLACE VIEW public.reporting_repropulse_monthly
WITH (security_invoker = true) AS
SELECT
  'repropulse'::text AS module,
  'cases_approved'::text AS metric,
  c.country_id,
  NULL::uuid AS district_id,
  date_trunc('month', c.created_at)::date AS month,
  count(*)::bigint AS value
FROM public.cases c
WHERE c.moderation_status = 'approved'
GROUP BY c.country_id, date_trunc('month', c.created_at);

CREATE OR REPLACE VIEW public.reporting_scorecard_monthly
WITH (security_invoker = true) AS
SELECT
  'scorecard'::text AS module,
  'scorecards_published'::text AS metric,
  s.country_id,
  NULL::uuid AS district_id,
  date_trunc('month', coalesce(s.submitted_at, s.created_at))::date AS month,
  count(*)::bigint AS value
FROM public.scorecard_submissions s
WHERE s.status = 'published'
GROUP BY s.country_id, date_trunc('month', coalesce(s.submitted_at, s.created_at));

-- Country comes from the district, or else from the organisation.
CREATE OR REPLACE VIEW public.reporting_sawasawa_monthly
WITH (security_invoker = true) AS
SELECT 'sawasawa'::text AS module, 'cases_identified'::text AS metric,
       coalesce(d.country_id, o.country_id) AS country_id, c.district_id,
       date_trunc('month', c.identified_at)::date AS month, count(*)::bigint AS value
FROM public.ssc_cases c
LEFT JOIN public.core_districts d ON d.id = c.district_id
LEFT JOIN public.core_organisations o ON o.id = c.organisation_id
GROUP BY coalesce(d.country_id, o.country_id), c.district_id, date_trunc('month', c.identified_at)
UNION ALL
SELECT 'sawasawa', 'sessions_held',
       coalesce(d.country_id, o.country_id), s.district_id,
       date_trunc('month', s.session_date)::date, count(*)::bigint
FROM public.ssc_sessions s
LEFT JOIN public.core_districts d ON d.id = s.district_id
LEFT JOIN public.core_organisations o ON o.id = s.organisation_id
GROUP BY coalesce(d.country_id, o.country_id), s.district_id, date_trunc('month', s.session_date)
UNION ALL
SELECT 'sawasawa', 'session_participants',
       coalesce(d.country_id, o.country_id), s.district_id,
       date_trunc('month', s.session_date)::date,
       sum(coalesce(h.n, 0) + coalesce(a.n, 0))::bigint
FROM public.ssc_sessions s
LEFT JOIN public.core_districts d ON d.id = s.district_id
LEFT JOIN public.core_organisations o ON o.id = s.organisation_id
LEFT JOIN (SELECT session_id, sum(count) AS n FROM public.ssc_session_headcounts GROUP BY session_id) h ON h.session_id = s.id
LEFT JOIN (SELECT session_id, count(*) AS n FROM public.ssc_session_attendees GROUP BY session_id) a ON a.session_id = s.id
GROUP BY coalesce(d.country_id, o.country_id), s.district_id, date_trunc('month', s.session_date);

CREATE OR REPLACE VIEW public.reporting_monthly_activity
WITH (security_invoker = true) AS
SELECT * FROM public.reporting_repropulse_monthly
UNION ALL
SELECT * FROM public.reporting_scorecard_monthly
UNION ALL
SELECT * FROM public.reporting_sawasawa_monthly;

-- The views are read only through the function below.
REVOKE ALL ON public.reporting_repropulse_monthly, public.reporting_scorecard_monthly,
  public.reporting_sawasawa_monthly, public.reporting_monthly_activity FROM PUBLIC, anon, authenticated;

-- Modules the caller may see in the cross-module report.
CREATE OR REPLACE FUNCTION public.reporting_allowed_modules()
RETURNS SETOF text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $$
  SELECT m.key
  FROM core_modules m
  WHERE auth.uid() IS NOT NULL
    AND (
      current_user_is_admin()
      OR (m.key IN ('repropulse', 'scorecard') AND EXISTS (
            SELECT 1 FROM core_user_module_roles r
            WHERE r.user_id = auth.uid() AND r.module = m.key AND r.revoked_at IS NULL))
      OR (m.key = 'sawasawa' AND EXISTS (
            SELECT 1 FROM core_user_module_roles r
            WHERE r.user_id = auth.uid() AND r.module = 'sawasawa' AND r.revoked_at IS NULL
              AND (r.role IN ('coordinator', 'me_officer', 'programme_officer')
                   OR (r.role = 'viewer' AND r.organisation_id IS NULL))))
    )
$$;

CREATE OR REPLACE FUNCTION public.reporting_module_activity(
  p_from date,
  p_to date,
  p_modules text[] DEFAULT NULL
)
RETURNS TABLE (
  module text,
  metric text,
  country_id uuid,
  country_name text,
  district_id uuid,
  district_name text,
  month date,
  value bigint,
  suppressed boolean
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $$
#variable_conflict use_column
DECLARE
  v_allowed text[];
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'not signed in' USING ERRCODE = '42501';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from OR p_to - p_from > 366 * 5 THEN
    RAISE EXCEPTION 'choose a period of at most five years' USING ERRCODE = '22023';
  END IF;

  SELECT coalesce(array_agg(m), '{}') INTO v_allowed
  FROM reporting_allowed_modules() AS m
  WHERE p_modules IS NULL OR m = ANY (p_modules);

  IF cardinality(v_allowed) = 0 THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;

  PERFORM core_write_audit('core', NULL, 'reporting_monthly_activity', NULL, 'view',
    jsonb_build_object('from', p_from, 'to', p_to, 'modules', to_jsonb(v_allowed)));

  RETURN QUERY
  SELECT a.module, a.metric, a.country_id, co.name, a.district_id, di.name, a.month,
         CASE WHEN small.is_small THEN NULL ELSE a.value END,
         small.is_small
  FROM reporting_monthly_activity a
  CROSS JOIN LATERAL (
    SELECT (a.module = 'sawasawa' AND a.metric = 'cases_identified' AND a.value BETWEEN 1 AND 4) AS is_small
  ) small
  LEFT JOIN countries co ON co.id = a.country_id
  LEFT JOIN core_districts di ON di.id = a.district_id
  WHERE a.module = ANY (v_allowed)
    AND a.month >= date_trunc('month', p_from)::date
    AND a.month <= p_to
  ORDER BY a.month, a.module, a.metric, co.name NULLS LAST, di.name NULLS LAST;
END;
$$;

REVOKE ALL ON FUNCTION public.reporting_allowed_modules() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.reporting_module_activity(date, date, text[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.reporting_allowed_modules() TO authenticated;
GRANT EXECUTE ON FUNCTION public.reporting_module_activity(date, date, text[]) TO authenticated;
