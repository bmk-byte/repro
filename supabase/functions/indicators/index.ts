// Calculates one indicator for the signed-in caller.
//   POST { code: 'REPRO-DEMO-1', filters: { from, to, countryId?, disaggregateBy? } }
//
// Totals only ever leave this function, never rows. The definition is read
// as the caller (so they must hold a role in its module), and the caller's
// scope decides which organisations are counted and whether small numbers
// are hidden. See docs/core-platform.md, "Indicator engine".

import { createClient } from 'npm:@supabase/supabase-js@2';
import { buildCorsHeaders } from '../_shared/cors.ts';
import {
  computeIndicator,
  IndicatorRequestError,
  type IndicatorDefinition,
  type Scope,
} from '../_shared/indicators/engine.ts';
import { REGISTRY, type IndicatorPorts } from '../_shared/indicators/registry.ts';

// Roles that see programme-wide row-level data in each module. Everyone else
// (e.g. RePropulse members, Sawa Sawa viewers) gets totals with small
// counts hidden.
const FULL_ACCESS_ROLES: Record<string, string[]> = {
  repropulse: ['moderator', 'partner_moderator', 'admin'],
  scorecard: ['editor'],
  sawasawa: [],
};

Deno.serve(async (req) => {
  const cors = buildCorsHeaders(req);
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

  if (req.method === 'OPTIONS') return new Response(null, { headers: cors });
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);

  const authHeader = req.headers.get('Authorization');
  if (!authHeader) return json({ error: 'Missing Authorization header' }, 401);

  const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, {
    global: { headers: { Authorization: authHeader } },
    auth: { persistSession: false },
  });
  const { data: { user } } = await db.auth.getUser();
  if (!user) return json({ error: 'Unauthorized' }, 401);

  let body: { code?: unknown; filters?: unknown };
  try {
    body = await req.json();
  } catch {
    return json({ error: 'Invalid JSON body' }, 400);
  }
  if (typeof body.code !== 'string') return json({ error: 'code is required' }, 400);

  // RLS on core_indicators returns nothing unless the caller has a role in its module.
  const { data: def, error: defError } = await db
    .from('core_indicators')
    .select('id, code, module, name, type, frequency, unit, source_key, allowed_disaggregations')
    .eq('code', body.code)
    .eq('active', true)
    .maybeSingle();
  if (defError) return json({ error: 'Could not load the indicator' }, 500);
  if (!def) return json({ error: 'Indicator not found' }, 404);

  const fullRoles = FULL_ACCESS_ROLES[def.module] ?? [];
  const { data: reach, error: scopeError } = await db.rpc('core_module_scope', {
    p_module: def.module,
    p_roles: fullRoles,
  });
  if (scopeError) return json({ error: 'Could not check your access' }, 500);
  const r = reach as { all: boolean; organisation_ids: string[] };
  const scope: Scope = {
    organisationIds: r.all ? 'all' : r.organisation_ids,
    // Anyone without a full-access role sees totals with small counts hidden.
    aggregateOnly: !r.all && r.organisation_ids.length === 0,
  };

  const ports: IndicatorPorts = {
    repropulse: {
      async approvedCases({ from, to, countryId }) {
        let q = db
          .from('cases')
          .select('created_at, country_id, countries(name)')
          .eq('moderation_status', 'approved')
          .gte('created_at', `${from}T00:00:00Z`)
          .lte('created_at', `${to}T23:59:59.999Z`)
          .limit(50_000);
        if (countryId) q = q.eq('country_id', countryId);
        const { data, error } = await q;
        if (error) throw new Error(error.message);
        return (data ?? []).map((r: { created_at: string; country_id: string | null; countries: { name: string } | null }) => ({
          created_at: r.created_at,
          country_id: r.country_id,
          country_name: r.countries?.name ?? null,
        }));
      },
    },
  };

  try {
    const result = await computeIndicator(def as IndicatorDefinition, body.filters, scope, REGISTRY, ports);
    const [{ data: targets }, { data: baselines }] = await Promise.all([
      db.from('core_indicator_targets')
        .select('organisation_id, country_id, period_start, period_end, target_value')
        .eq('indicator_id', def.id),
      db.from('core_indicator_baselines')
        .select('organisation_id, country_id, baseline_value, baseline_date')
        .eq('indicator_id', def.id),
    ]);
    return json({ ...result, targets: targets ?? [], baselines: baselines ?? [] });
  } catch (err) {
    if (err instanceof IndicatorRequestError) return json({ error: err.message }, 400);
    console.error('indicators: calculation failed', err);
    return json({ error: 'Could not calculate the indicator' }, 500);
  }
});
