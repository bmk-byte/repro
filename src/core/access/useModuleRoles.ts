import { useEffect, useState, useCallback } from 'react';
import { supabase } from '../../lib/supabase';
import { reportError } from '../../lib/errorReporting';
import { hasModuleRole, availableModules, type ModuleKey, type ModuleRoleGrant } from './moduleRoles';

/**
 * The signed-in user's module roles (RLS returns only their own). For UI
 * gating only; the database enforces every rule itself.
 */
export function useModuleRoles(userId: string | null | undefined) {
  const [grants, setGrants] = useState<ModuleRoleGrant[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    if (!userId) {
      setGrants([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    supabase
      .from('core_user_module_roles')
      .select('module, role, organisation_id')
      .eq('user_id', userId)
      .is('revoked_at', null)
      .then(({ data, error }) => {
        if (cancelled) return;
        if (error) {
          // Before the Phase 1 migrations are applied the table does not
          // exist; the app then behaves exactly as before, without noise.
          if (error.code !== '42P01' && error.code !== 'PGRST205') {
            reportError(error, { context: 'useModuleRoles', category: 'SECURITY' });
          }
          setGrants([]);
        } else {
          setGrants((data ?? []) as ModuleRoleGrant[]);
        }
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [userId]);

  const has = useCallback(
    (module: ModuleKey, roles?: string[], organisationId?: string | null) =>
      hasModuleRole(grants, module, roles, organisationId),
    [grants]
  );

  return { grants, loading, has, modules: availableModules(grants) };
}
