// Client-side mirror of core_has_module_role (supabase/migrations/
// 20261207100200_core_module_roles.sql). For deciding what to SHOW only:
// every read and write is checked again by the database, whatever this says.

export type ModuleKey = 'repropulse' | 'scorecard' | 'sawasawa';

export interface ModuleRoleGrant {
  module: string;
  role: string;
  organisation_id: string | null;
}

export const MODULES: ModuleKey[] = ['repropulse', 'scorecard', 'sawasawa'];

/** Roles that only apply within one organisation (see core_module_role_catalog). */
const ORGANISATION_SCOPED = new Set(['repropulse:partner_moderator', 'sawasawa:ssc', 'sawasawa:partner_supervisor']);

/**
 * Whether the grants include one of `roles` in `module` (any role if `roles`
 * is omitted). With `organisationId`, a grant counts if it is for that
 * organisation or is an all-organisation grant of a role that is not
 * organisation-scoped. A scoped role with no organisation counts for nothing.
 */
export function hasModuleRole(
  grants: ModuleRoleGrant[],
  module: ModuleKey,
  roles?: string[],
  organisationId?: string | null
): boolean {
  return grants.some((g) => {
    if (g.module !== module) return false;
    if (roles && !roles.includes(g.role)) return false;
    const scoped = ORGANISATION_SCOPED.has(`${g.module}:${g.role}`);
    if (scoped && !g.organisation_id) return false;
    if (organisationId === undefined) return true;
    return g.organisation_id === organisationId || (!scoped && g.organisation_id === null);
  });
}

/** Modules the user can open, in a fixed order. Scorecard needs the editor role. */
export function availableModules(grants: ModuleRoleGrant[]): ModuleKey[] {
  return MODULES.filter((m) =>
    m === 'scorecard' ? hasModuleRole(grants, m, ['editor']) : hasModuleRole(grants, m)
  );
}
