/*
  # Core: indicator engine (definitions, targets, baselines)

  1. Why
    - Every chart today is hardcoded and adds up rows in the browser. Sawa
      Sawa reports 16 MEAL indicators with targets and baselines, and some
      of its roles may only ever see totals, never rows. So indicators are
      defined here and calculated on the server, by the `indicators` Edge
      Function, from source functions registered in
      supabase/functions/_shared/indicators/registry.ts.

  2. Changes (all new; existing charts are untouched)
    - core_indicators: code, name, definition, type, frequency, unit,
      source_key (which registered function calculates it), the
      breakdowns it allows, and owner.
    - core_indicator_targets and core_indicator_baselines, optionally per
      organisation and per country. Changes are audited.
    - Seeded with one demo indicator, REPRO-DEMO-1 (approved cases per
      month), to prove the pipeline end to end.
    - Anyone with a role in a module can read its indicator definitions,
      targets and baselines (these are not sensitive). Only admins set
      targets and baselines in Phase 1; Sawa Sawa adds its M&E roles in
      Phase 2.

  3. Rollback
    - DROP the three tables. Nothing else depends on them.
*/

CREATE TABLE IF NOT EXISTS public.core_indicators (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  module text NOT NULL REFERENCES public.core_modules(key),
  code text NOT NULL UNIQUE CHECK (code ~ '^[A-Z0-9][A-Z0-9-]{1,40}$'),
  name text NOT NULL,
  definition text NOT NULL,
  type text NOT NULL CHECK (type IN ('count', 'percentage', 'ratio', 'average')),
  frequency text NOT NULL CHECK (frequency IN ('monthly', 'quarterly', 'annual', 'per_cycle')),
  unit text,
  source_key text NOT NULL,
  allowed_disaggregations text[] NOT NULL DEFAULT '{}',
  owner text,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.core_indicator_targets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  indicator_id uuid NOT NULL REFERENCES public.core_indicators(id) ON DELETE CASCADE,
  organisation_id uuid REFERENCES public.core_organisations(id) ON DELETE RESTRICT,
  country_id uuid,
  period_start date NOT NULL,
  period_end date NOT NULL CHECK (period_end >= period_start),
  target_value numeric NOT NULL,
  note text,
  set_by uuid DEFAULT auth.uid(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_core_indicator_targets
  ON public.core_indicator_targets (indicator_id, coalesce(organisation_id::text, ''), coalesce(country_id::text, ''), period_start);

CREATE TABLE IF NOT EXISTS public.core_indicator_baselines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  indicator_id uuid NOT NULL REFERENCES public.core_indicators(id) ON DELETE CASCADE,
  organisation_id uuid REFERENCES public.core_organisations(id) ON DELETE RESTRICT,
  country_id uuid,
  baseline_value numeric NOT NULL,
  baseline_date date NOT NULL,
  source text,
  set_by uuid DEFAULT auth.uid(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_core_indicator_baselines
  ON public.core_indicator_baselines (indicator_id, coalesce(organisation_id::text, ''), coalesce(country_id::text, ''));

-- Who may set targets and baselines for a module's indicators.
CREATE OR REPLACE FUNCTION public.core_can_manage_indicators(p_module text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $$
  SELECT current_user_is_admin()
$$;

CREATE OR REPLACE FUNCTION public.core_has_any_module_role(p_module text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $$
  SELECT EXISTS (SELECT 1 FROM core_user_module_roles
                 WHERE user_id = auth.uid() AND module = p_module AND revoked_at IS NULL)
$$;

-- The caller's reach within a module for the given roles: every
-- organisation (a non-organisation-scoped role with no organisation), or a
-- list. A scoped role with no organisation (an unmatched partner moderator)
-- reaches nothing, never everything.
CREATE OR REPLACE FUNCTION public.core_module_scope(p_module text, p_roles text[])
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $$
  SELECT jsonb_build_object(
    'all', EXISTS (
      SELECT 1 FROM core_user_module_roles r
      JOIN core_module_role_catalog c ON c.module = r.module AND c.role = r.role
      WHERE r.user_id = auth.uid() AND r.module = p_module AND r.role = ANY (p_roles)
        AND r.revoked_at IS NULL AND r.organisation_id IS NULL AND NOT c.organisation_scoped
    ),
    'organisation_ids', coalesce((
      SELECT jsonb_agg(DISTINCT r.organisation_id)
      FROM core_user_module_roles r
      WHERE r.user_id = auth.uid() AND r.module = p_module AND r.role = ANY (p_roles)
        AND r.revoked_at IS NULL AND r.organisation_id IS NOT NULL
    ), '[]'::jsonb)
  )
$$;
REVOKE ALL ON FUNCTION public.core_module_scope(text, text[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.core_module_scope(text, text[]) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.core_can_manage_indicators(text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.core_has_any_module_role(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.core_can_manage_indicators(text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.core_has_any_module_role(text) TO authenticated, service_role;

ALTER TABLE public.core_indicators ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.core_indicator_targets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.core_indicator_baselines ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Module members read indicators" ON public.core_indicators
  FOR SELECT TO authenticated USING (public.core_has_any_module_role(module));

CREATE POLICY "Module members read targets" ON public.core_indicator_targets
  FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.core_indicators i
                 WHERE i.id = indicator_id AND public.core_has_any_module_role(i.module)));
CREATE POLICY "Indicator managers write targets" ON public.core_indicator_targets
  FOR ALL TO authenticated
  USING (EXISTS (SELECT 1 FROM public.core_indicators i
                 WHERE i.id = indicator_id AND public.core_can_manage_indicators(i.module)))
  WITH CHECK (EXISTS (SELECT 1 FROM public.core_indicators i
                      WHERE i.id = indicator_id AND public.core_can_manage_indicators(i.module)));

CREATE POLICY "Module members read baselines" ON public.core_indicator_baselines
  FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.core_indicators i
                 WHERE i.id = indicator_id AND public.core_has_any_module_role(i.module)));
CREATE POLICY "Indicator managers write baselines" ON public.core_indicator_baselines
  FOR ALL TO authenticated
  USING (EXISTS (SELECT 1 FROM public.core_indicators i
                 WHERE i.id = indicator_id AND public.core_can_manage_indicators(i.module)))
  WITH CHECK (EXISTS (SELECT 1 FROM public.core_indicators i
                      WHERE i.id = indicator_id AND public.core_can_manage_indicators(i.module)));

REVOKE ALL ON public.core_indicators, public.core_indicator_targets, public.core_indicator_baselines
  FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.core_indicators TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.core_indicator_targets, public.core_indicator_baselines TO authenticated;
GRANT SELECT ON public.core_indicators, public.core_indicator_targets, public.core_indicator_baselines TO service_role;

DROP TRIGGER IF EXISTS core_indicator_targets_audit ON public.core_indicator_targets;
CREATE TRIGGER core_indicator_targets_audit
  AFTER INSERT OR UPDATE OR DELETE ON public.core_indicator_targets
  FOR EACH ROW EXECUTE FUNCTION public.core_audit_row_change('core');
DROP TRIGGER IF EXISTS core_indicator_baselines_audit ON public.core_indicator_baselines;
CREATE TRIGGER core_indicator_baselines_audit
  AFTER INSERT OR UPDATE OR DELETE ON public.core_indicator_baselines
  FOR EACH ROW EXECUTE FUNCTION public.core_audit_row_change('core');

INSERT INTO public.core_indicators
  (module, code, name, definition, type, frequency, unit, source_key, allowed_disaggregations, owner)
VALUES
  ('repropulse', 'REPRO-DEMO-1', 'Approved cases per month',
   'Number of cases approved for publication, by the month they were submitted. Demonstrates the indicator engine; existing RePropulse charts are unchanged.',
   'count', 'monthly', 'cases', 'repropulse.approved_cases', ARRAY['country'], 'Afya na Haki')
ON CONFLICT (code) DO NOTHING;
