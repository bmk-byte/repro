// What the signed-in user may SEE in Sawa Sawa (brief §2.1). For showing and
// hiding screens only: every read and write is checked again by the
// database (supabase/migrations/20261208090*_ssc_*.sql), whatever this says.

import type { ModuleRoleGrant } from '../core/access/moduleRoles';

export type SscRole = 'ssc' | 'partner_supervisor' | 'coordinator' | 'me_officer' | 'programme_officer' | 'viewer';

export interface SscAccess {
  roles: Set<SscRole>;
  isMember: boolean;
  /** Organisations where the user is an SSC. */
  sscOrgs: string[];
  /** Organisations the user supervises. */
  supervisedOrgs: string[];
  /** Organisations where the user can record cases, sessions, meetings and surveys. */
  fieldOrgs: string[];
  isCoordinator: boolean;
  isProgrammeOfficer: boolean;
  isMeOfficer: boolean;
  /** Sees case lists (never survivor identity unless handling SSC or supervisor). */
  canSeeCases: boolean;
  canRecordField: boolean;
  canSeeTraining: boolean;
  canManageTraining: boolean;
  canSeeSustainability: boolean;
  canSeePlans: boolean;
  canReviewRegistrations: boolean;
  canSeeIndicators: boolean;
  canManageSettings: boolean;
  canSeeActivityLog: boolean;
  /** Platform admin (RePropulse admin role): may run survivor key rotation. */
  isPlatformAdmin: boolean;
}

const unique = (xs: string[]) => [...new Set(xs)];

export function sscAccess(grants: ModuleRoleGrant[]): SscAccess {
  const mine = grants.filter((g) => g.module === 'sawasawa');
  const roles = new Set(mine.map((g) => g.role as SscRole));
  const orgsFor = (role: SscRole) => unique(mine.filter((g) => g.role === role && g.organisation_id).map((g) => g.organisation_id as string));
  const sscOrgs = orgsFor('ssc');
  const supervisedOrgs = orgsFor('partner_supervisor');
  const fieldOrgs = unique([...sscOrgs, ...supervisedOrgs]);
  const isCoordinator = roles.has('coordinator');
  const isProgrammeOfficer = roles.has('programme_officer');
  const isMeOfficer = roles.has('me_officer');
  return {
    roles,
    isMember: mine.length > 0,
    sscOrgs,
    supervisedOrgs,
    fieldOrgs,
    isCoordinator,
    isProgrammeOfficer,
    isMeOfficer,
    canSeeCases: fieldOrgs.length > 0 || isCoordinator,
    canRecordField: fieldOrgs.length > 0,
    canSeeTraining: fieldOrgs.length > 0 || isCoordinator || isProgrammeOfficer,
    canManageTraining: isCoordinator || isProgrammeOfficer,
    canSeeSustainability: fieldOrgs.length > 0 || isCoordinator || isProgrammeOfficer,
    canSeePlans: supervisedOrgs.length > 0 || isCoordinator || isProgrammeOfficer,
    canReviewRegistrations: supervisedOrgs.length > 0,
    canSeeIndicators: mine.length > 0,
    canManageSettings: isCoordinator,
    canSeeActivityLog: isCoordinator || isMeOfficer,
    isPlatformAdmin: grants.some((g) => g.module === 'repropulse' && g.role === 'admin'),
  };
}
