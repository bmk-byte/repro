import { useEffect, useState, useCallback } from 'react';
import { supabase } from '../../lib/supabase';
import { reportError } from '../../lib/errorReporting';
import { isNetworkError } from '../../lib/networkErrors';
import { hasModuleRole, availableModules, type ModuleKey, type ModuleRoleGrant } from './moduleRoles';

const CACHE_PREFIX = 'core-module-roles:';

/**
 * Last roles loaded online, so a module that works offline (Sawa Sawa field
 * forms) still opens with no connection. Role names and organisation ids
 * only; UI gating only (the database checks every write itself); removed
 * on sign-out (clearCachedModuleRoles).
 */
function readCachedGrants(userId: string): ModuleRoleGrant[] | null {
  try {
    const raw = localStorage.getItem(CACHE_PREFIX + userId);
    return raw ? (JSON.parse(raw) as ModuleRoleGrant[]) : null;
  } catch {
    return null;
  }
}

function writeCachedGrants(userId: string, grants: ModuleRoleGrant[]) {
  try {
    localStorage.setItem(CACHE_PREFIX + userId, JSON.stringify(grants));
  } catch {
    // storage full or unavailable
  }
}

export function clearCachedModuleRoles() {
  try {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const key = localStorage.key(i);
      if (key?.startsWith(CACHE_PREFIX)) localStorage.removeItem(key);
    }
  } catch {
    // storage unavailable
  }
}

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
        if (error && isNetworkError(error)) {
          setGrants(readCachedGrants(userId) ?? []);
        } else if (error) {
          // Before the Phase 1 migrations are applied the table does not
          // exist; the app then behaves exactly as before, without noise.
          if (error.code !== '42P01' && error.code !== 'PGRST205') {
            reportError(error, { context: 'useModuleRoles', category: 'SECURITY' });
          }
          setGrants([]);
        } else {
          setGrants((data ?? []) as ModuleRoleGrant[]);
          writeCachedGrants(userId, (data ?? []) as ModuleRoleGrant[]);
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
