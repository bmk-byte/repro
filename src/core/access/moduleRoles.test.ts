import { describe, it, expect } from 'vitest';
import { hasModuleRole, availableModules, type ModuleRoleGrant } from './moduleRoles';

const g = (module: string, role: string, organisation_id: string | null = null): ModuleRoleGrant => ({ module, role, organisation_id });

describe('hasModuleRole (UI mirror of core_has_module_role)', () => {
  it('matches module and role', () => {
    const grants = [g('repropulse', 'moderator')];
    expect(hasModuleRole(grants, 'repropulse')).toBe(true);
    expect(hasModuleRole(grants, 'repropulse', ['moderator'])).toBe(true);
    expect(hasModuleRole(grants, 'repropulse', ['admin'])).toBe(false);
    expect(hasModuleRole(grants, 'sawasawa')).toBe(false);
  });

  it('treats an all-organisation grant as covering every organisation', () => {
    expect(hasModuleRole([g('repropulse', 'moderator')], 'repropulse', ['moderator'], 'org-a')).toBe(true);
  });

  it('limits organisation-scoped roles to their organisation', () => {
    const grants = [g('repropulse', 'partner_moderator', 'org-a')];
    expect(hasModuleRole(grants, 'repropulse', undefined, 'org-a')).toBe(true);
    expect(hasModuleRole(grants, 'repropulse', undefined, 'org-b')).toBe(false);
  });

  it('never treats a scoped role with no organisation as covering everyone', () => {
    const grants = [g('repropulse', 'partner_moderator', null)];
    expect(hasModuleRole(grants, 'repropulse', ['partner_moderator'])).toBe(false);
    expect(hasModuleRole(grants, 'repropulse', ['partner_moderator'], 'org-a')).toBe(false);
  });
});

describe('availableModules', () => {
  it('lists only modules the user holds, scorecard only for editors', () => {
    expect(availableModules([g('repropulse', 'member')])).toEqual(['repropulse']);
    expect(availableModules([g('repropulse', 'member'), g('scorecard', 'editor'), g('sawasawa', 'ssc', 'o')])).toEqual([
      'repropulse', 'scorecard', 'sawasawa',
    ]);
  });
});
