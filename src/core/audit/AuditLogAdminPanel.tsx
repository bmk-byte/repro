import React from 'react';
import { useTranslation } from 'react-i18next';
import { supabase } from '../../lib/supabase';
import { reportError } from '../../lib/errorReporting';
import { Button, Card, EmptyState, ErrorState, Input, LoadingState, Select } from '../../components/ui';

interface AuditRow {
  id: number;
  at: string;
  actor_user_id: string | null;
  module: string;
  organisation_id: string | null;
  entity_type: string;
  entity_id: string | null;
  action: string;
  changed_fields: Record<string, unknown> | null;
}

interface Filters {
  module: string;
  action: string;
  entityType: string;
  actorEmail: string;
  from: string;
  to: string;
}

const PAGE_SIZE = 50;
const EMPTY: Filters = { module: '', action: '', entityType: '', actorEmail: '', from: '', to: '' };

/**
 * Read-only view of core_audit_log for admins (RLS lets nobody else read
 * it). Paged on the server. Redacted values arrive already redacted.
 */
export default function AuditLogAdminPanel() {
  const { t } = useTranslation('core');
  const [draft, setDraft] = React.useState<Filters>(EMPTY);
  const [filters, setFilters] = React.useState<Filters>(EMPTY);
  const [page, setPage] = React.useState(0);
  const [rows, setRows] = React.useState<AuditRow[]>([]);
  const [emails, setEmails] = React.useState<Record<string, string>>({});
  const [hasMore, setHasMore] = React.useState(false);
  const [loading, setLoading] = React.useState(true);
  const [failed, setFailed] = React.useState(false);

  const load = React.useCallback(async () => {
    setLoading(true);
    setFailed(false);
    try {
      let actorId: string | null = null;
      if (filters.actorEmail.trim()) {
        const { data, error } = await supabase.from('profiles').select('id').ilike('email', filters.actorEmail.trim()).maybeSingle();
        if (error) throw error;
        if (!data) {
          setRows([]);
          setHasMore(false);
          return;
        }
        actorId = data.id;
      }

      let q = supabase
        .from('core_audit_log')
        .select('id, at, actor_user_id, module, organisation_id, entity_type, entity_id, action, changed_fields')
        .order('at', { ascending: false })
        .order('id', { ascending: false })
        .range(page * PAGE_SIZE, page * PAGE_SIZE + PAGE_SIZE); // one extra row tells us if there is a next page
      if (filters.module) q = q.eq('module', filters.module);
      if (filters.action) q = q.eq('action', filters.action);
      if (filters.entityType.trim()) q = q.eq('entity_type', filters.entityType.trim());
      if (actorId) q = q.eq('actor_user_id', actorId);
      if (filters.from) q = q.gte('at', `${filters.from}T00:00:00`);
      if (filters.to) q = q.lte('at', `${filters.to}T23:59:59.999`);

      const { data, error } = await q;
      if (error) throw error;
      const list = (data ?? []) as AuditRow[];
      setHasMore(list.length > PAGE_SIZE);
      const pageRows = list.slice(0, PAGE_SIZE);
      setRows(pageRows);

      const ids = [...new Set(pageRows.map((r) => r.actor_user_id).filter((x): x is string => !!x))];
      if (ids.length) {
        const { data: people } = await supabase.from('profiles').select('id, email').in('id', ids);
        setEmails(Object.fromEntries((people ?? []).map((p: { id: string; email: string }) => [p.id, p.email])));
      }
    } catch (err) {
      reportError(err, { context: 'AuditLogAdminPanel.load', category: 'DATA' });
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }, [filters, page]);

  React.useEffect(() => {
    load();
  }, [load]);

  const apply = (e: React.FormEvent) => {
    e.preventDefault();
    setPage(0);
    setFilters(draft);
  };

  return (
    <div className="max-w-7xl mx-auto px-4 space-y-6">
      <div>
        <h2 className="text-2xl font-semibold text-stone-900">{t('audit.title')}</h2>
        <p className="mt-1 text-sm text-stone-500">{t('audit.subtitle')}</p>
      </div>

      <Card>
        <form onSubmit={apply} className="grid gap-4 md:grid-cols-3 lg:grid-cols-6 items-end">
          <Select label={t('audit.module')} value={draft.module} onChange={(e) => setDraft({ ...draft, module: e.target.value })}>
            <option value="">{t('roles.allModules')}</option>
            {['repropulse', 'scorecard', 'sawasawa', 'core'].map((m) => (
              <option key={m} value={m}>{t(`modules.${m}`, { defaultValue: m })}</option>
            ))}
          </Select>
          <Select label={t('audit.action')} value={draft.action} onChange={(e) => setDraft({ ...draft, action: e.target.value })}>
            <option value="">{t('audit.allActions')}</option>
            {['create', 'update', 'delete', 'view', 'export'].map((a) => (
              <option key={a} value={a}>{a}</option>
            ))}
          </Select>
          <Input label={t('audit.entityType')} value={draft.entityType} onChange={(e) => setDraft({ ...draft, entityType: e.target.value })} />
          <Input label={t('audit.actor')} type="email" value={draft.actorEmail} onChange={(e) => setDraft({ ...draft, actorEmail: e.target.value })} />
          <Input label={t('audit.from')} type="date" value={draft.from} onChange={(e) => setDraft({ ...draft, from: e.target.value })} />
          <Input label={t('audit.to')} type="date" value={draft.to} onChange={(e) => setDraft({ ...draft, to: e.target.value })} />
          <div className="md:col-span-3 lg:col-span-6">
            <Button type="submit">{t('audit.apply')}</Button>
          </div>
        </form>
      </Card>

      <Card padding="none">
        {loading ? (
          <LoadingState />
        ) : failed ? (
          <ErrorState action={<Button variant="secondary" onClick={load}>↻</Button>} />
        ) : rows.length === 0 ? (
          <EmptyState title={t('audit.empty')} />
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-stone-200 text-sm">
              <thead className="bg-stone-50 text-left text-xs font-medium uppercase tracking-wide text-stone-500">
                <tr>
                  <th className="px-4 py-3">{t('audit.when')}</th>
                  <th className="px-4 py-3">{t('audit.who')}</th>
                  <th className="px-4 py-3">{t('audit.module')}</th>
                  <th className="px-4 py-3">{t('audit.action')}</th>
                  <th className="px-4 py-3">{t('audit.entity')}</th>
                  <th className="px-4 py-3">{t('audit.changes')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-stone-100 align-top">
                {rows.map((r) => (
                  <tr key={r.id}>
                    <td className="px-4 py-3 whitespace-nowrap">{new Date(r.at).toLocaleString()}</td>
                    <td className="px-4 py-3">{r.actor_user_id ? emails[r.actor_user_id] ?? r.actor_user_id : t('audit.system')}</td>
                    <td className="px-4 py-3">{r.module}</td>
                    <td className="px-4 py-3">{r.action}</td>
                    <td className="px-4 py-3">
                      <div>{r.entity_type}</div>
                      {r.entity_id && <div className="text-xs text-stone-500 break-all">{r.entity_id}</div>}
                    </td>
                    <td className="px-4 py-3">
                      {r.changed_fields && Object.keys(r.changed_fields).length > 0 && (
                        <pre className="max-w-md max-h-40 overflow-auto whitespace-pre-wrap break-all text-xs text-stone-600">
                          {JSON.stringify(r.changed_fields, null, 1)}
                        </pre>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div className="flex items-center justify-between gap-4 border-t border-stone-100 p-4">
          <Button variant="outline" size="sm" disabled={page === 0 || loading} onClick={() => setPage((p) => p - 1)}>
            {t('audit.previous')}
          </Button>
          <span className="text-sm text-stone-500">{t('audit.page', { page: page + 1 })}</span>
          <Button variant="outline" size="sm" disabled={!hasMore || loading} onClick={() => setPage((p) => p + 1)}>
            {t('audit.next')}
          </Button>
        </div>
      </Card>
    </div>
  );
}
