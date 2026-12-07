import React from 'react';
import { useTranslation } from 'react-i18next';
import { supabase } from '../../lib/supabase';
import { toast } from '../../lib/toast';
import { reportError } from '../../lib/errorReporting';
import { Button, Card, ConfirmDialog, EmptyState, ErrorState, Input, LoadingState, Select } from '../../components/ui';

interface RoleRow {
  id: string;
  user_id: string;
  email: string | null;
  full_name: string | null;
  module: string;
  role: string;
  organisation_id: string | null;
  organisation_name: string | null;
  source: 'admin' | 'legacy_flags' | 'approval';
  granted_at: string;
}

interface CatalogRow {
  module: string;
  role: string;
  description: string;
  organisation_scoped: boolean;
}

interface Organisation {
  id: string;
  name: string;
}

/**
 * Admin screen for module roles. RePropulse and Scorecard roles mirror the
 * existing flags (granted on the Moderators/Admins/Scorecard editors
 * screens), so they are listed read-only; only Sawa Sawa roles are granted
 * and revoked here. The database refuses anything else regardless.
 */
export default function ModuleRolesAdminPanel() {
  const { t } = useTranslation('core');
  const [rows, setRows] = React.useState<RoleRow[]>([]);
  const [catalog, setCatalog] = React.useState<CatalogRow[]>([]);
  const [orgs, setOrgs] = React.useState<Organisation[]>([]);
  const [moduleFilter, setModuleFilter] = React.useState('');
  const [loading, setLoading] = React.useState(true);
  const [failed, setFailed] = React.useState(false);
  const [toRevoke, setToRevoke] = React.useState<RoleRow | null>(null);
  const [grant, setGrant] = React.useState({ email: '', role: '', organisationId: '' });
  const [busy, setBusy] = React.useState(false);

  const load = React.useCallback(async () => {
    setLoading(true);
    setFailed(false);
    const [list, cat, org] = await Promise.all([
      supabase.rpc('core_list_module_roles', { p_module: moduleFilter || null }),
      supabase.from('core_module_role_catalog').select('module, role, description, organisation_scoped').order('module'),
      supabase.from('core_organisations').select('id, name').eq('active', true).order('name'),
    ]);
    if (list.error || cat.error || org.error) {
      reportError(list.error ?? cat.error ?? org.error, { context: 'ModuleRolesAdminPanel.load', category: 'DATA' });
      setFailed(true);
    } else {
      setRows((list.data ?? []) as RoleRow[]);
      setCatalog((cat.data ?? []) as CatalogRow[]);
      setOrgs((org.data ?? []) as Organisation[]);
    }
    setLoading(false);
  }, [moduleFilter]);

  React.useEffect(() => {
    load();
  }, [load]);

  const grantable = catalog.filter((c) => c.module === 'sawasawa');
  const selectedRole = grantable.find((c) => c.role === grant.role);
  const moduleLabel = (m: string) => t(`modules.${m}`, { defaultValue: m });

  const submitGrant = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const { data: profile, error: lookupError } = await supabase
        .from('profiles')
        .select('id')
        .ilike('email', grant.email.trim())
        .maybeSingle();
      if (lookupError) throw lookupError;
      if (!profile) {
        toast.error(t('roles.userNotFound'));
        return;
      }
      const { error } = await supabase.rpc('core_grant_module_role', {
        p_user_id: profile.id,
        p_module: 'sawasawa',
        p_role: grant.role,
        p_organisation_id: grant.organisationId || null,
      });
      if (error) throw error;
      toast.success(t('roles.granted_ok'));
      setGrant({ email: '', role: '', organisationId: '' });
      load();
    } catch (err) {
      reportError(err, { context: 'ModuleRolesAdminPanel.grant', category: 'DATA' });
      toast.error((err as { message?: string }).message ?? String(err));
    } finally {
      setBusy(false);
    }
  };

  const confirmRevoke = async () => {
    if (!toRevoke) return;
    const { error } = await supabase.rpc('core_revoke_module_role', { p_grant_id: toRevoke.id });
    setToRevoke(null);
    if (error) {
      reportError(error, { context: 'ModuleRolesAdminPanel.revoke', category: 'DATA' });
      toast.error(error.message);
      return;
    }
    toast.success(t('roles.revoked_ok'));
    load();
  };

  return (
    <div className="max-w-6xl mx-auto px-4 space-y-6">
      <div>
        <h2 className="text-2xl font-semibold text-stone-900">{t('roles.title')}</h2>
        <p className="mt-1 text-sm text-stone-500">{t('roles.subtitle')}</p>
      </div>

      <Card>
        <h3 className="text-base font-semibold text-stone-900 mb-4">{t('roles.grantTitle')}</h3>
        {grantable.length === 0 ? (
          <p className="text-sm text-stone-500">{t('roles.noSawaSawaRoles')}</p>
        ) : (
          <form onSubmit={submitGrant} className="grid gap-4 md:grid-cols-4 items-end">
            <Input
              label={t('roles.userEmail')}
              type="email"
              required
              value={grant.email}
              onChange={(e) => setGrant({ ...grant, email: e.target.value })}
            />
            <Select label={t('roles.role')} required value={grant.role} onChange={(e) => setGrant({ ...grant, role: e.target.value })}>
              <option value="" />
              {grantable.map((c) => (
                <option key={c.role} value={c.role}>{c.role}</option>
              ))}
            </Select>
            <Select
              label={t('roles.organisation')}
              required={selectedRole?.organisation_scoped}
              value={grant.organisationId}
              onChange={(e) => setGrant({ ...grant, organisationId: e.target.value })}
            >
              <option value="">{t('roles.allOrganisations')}</option>
              {orgs.map((o) => (
                <option key={o.id} value={o.id}>{o.name}</option>
              ))}
            </Select>
            <Button type="submit" loading={busy}>{t('roles.grant')}</Button>
          </form>
        )}
      </Card>

      <Card padding="none">
        <div className="p-4 border-b border-stone-100 max-w-xs">
          <Select label={t('roles.module')} value={moduleFilter} onChange={(e) => setModuleFilter(e.target.value)}>
            <option value="">{t('roles.allModules')}</option>
            {['repropulse', 'scorecard', 'sawasawa'].map((m) => (
              <option key={m} value={m}>{moduleLabel(m)}</option>
            ))}
          </Select>
        </div>
        {loading ? (
          <LoadingState />
        ) : failed ? (
          <ErrorState action={<Button variant="secondary" onClick={load}>↻</Button>} />
        ) : rows.length === 0 ? (
          <EmptyState title={t('roles.empty')} />
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-stone-200 text-sm">
              <thead className="bg-stone-50 text-left text-xs font-medium uppercase tracking-wide text-stone-500">
                <tr>
                  <th className="px-4 py-3">{t('roles.user')}</th>
                  <th className="px-4 py-3">{t('roles.module')}</th>
                  <th className="px-4 py-3">{t('roles.role')}</th>
                  <th className="px-4 py-3">{t('roles.organisation')}</th>
                  <th className="px-4 py-3">{t('roles.source')}</th>
                  <th className="px-4 py-3">{t('roles.granted')}</th>
                  <th className="px-4 py-3"><span className="sr-only">{t('roles.actions')}</span></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-stone-100">
                {rows.map((r) => (
                  <tr key={r.id}>
                    <td className="px-4 py-3">
                      <div className="font-medium text-stone-900">{r.full_name || r.email}</div>
                      {r.full_name && <div className="text-stone-500">{r.email}</div>}
                    </td>
                    <td className="px-4 py-3">{moduleLabel(r.module)}</td>
                    <td className="px-4 py-3">{r.role}</td>
                    <td className="px-4 py-3">{r.organisation_name ?? t('roles.allOrganisations')}</td>
                    <td className="px-4 py-3">{t(`roles.sources.${r.source}`)}</td>
                    <td className="px-4 py-3 whitespace-nowrap">{new Date(r.granted_at).toLocaleDateString()}</td>
                    <td className="px-4 py-3 text-right">
                      {r.source !== 'legacy_flags' && (
                        <Button variant="ghost" size="sm" onClick={() => setToRevoke(r)}>{t('roles.revoke')}</Button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <ConfirmDialog
        isOpen={!!toRevoke}
        title={t('roles.revoke')}
        description={toRevoke ? t('roles.revokeConfirm', { role: toRevoke.role, module: moduleLabel(toRevoke.module), user: toRevoke.email ?? '' }) : ''}
        confirmLabel={t('roles.revoke')}
        confirmVariant="danger"
        onConfirm={confirmRevoke}
        onClose={() => setToRevoke(null)}
      />
    </div>
  );
}
