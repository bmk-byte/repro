import React from 'react';
import { useTranslation } from 'react-i18next';
import { Plus } from 'lucide-react';
import { Badge, Button, Card, Input, Modal, Select } from '../../components/ui';
import { toast } from '../../lib/toast';
import { useSsc } from '../SscContext';
import { listProviders, saveProvider } from '../data/api';
import { SERVICE_TYPES, type Provider } from '../data/types';
import { Loadable, PageHeader, Table, errorText, useLoad } from '../ui';

/** Service provider directory used for referrals (brief §2.3). */
export default function ProvidersPage() {
  const { t } = useTranslation('sawasawa');
  const { access, districts, districtName } = useSsc();
  const state = useLoad(listProviders, []);
  const [editing, setEditing] = React.useState<Partial<Provider> | null>(null);
  const [saving, setSaving] = React.useState(false);
  const canEdit = access.isCoordinator || access.supervisedOrgs.length > 0;

  async function save() {
    if (!editing) return;
    setSaving(true);
    try {
      await saveProvider({ ...editing, district_id: editing.district_id || null });
      setEditing(null);
      state.reload();
    } catch (err) {
      toast.error(errorText(err, t('common.saveFailed')));
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <PageHeader title={t('providers.title')}
        actions={canEdit && <Button onClick={() => setEditing({ name: '', type: 'health', active: true })}><Plus className="h-4 w-4" />{t('providers.add')}</Button>} />
      <Loadable state={state}>
        {(list) => (
          <Card>
            <Table
              empty={t('providers.empty')}
              head={[t('common.name'), t('cases.serviceType'), t('common.district'), t('providers.phone'), t('providers.address'), '']}
              rows={list.map((p) => [
                <span key="n" className={p.active ? '' : 'text-stone-400'}>{p.name}{!p.active && <Badge className="ml-2">{t('providers.inactive')}</Badge>}</span>,
                t(`service.${p.type}`), districtName(p.district_id), p.phone ?? '—', p.address ?? '—',
                canEdit ? <Button key="e" size="sm" variant="ghost" onClick={() => setEditing(p)}>{t('common.edit')}</Button> : null,
              ])}
            />
          </Card>
        )}
      </Loadable>
      <Modal isOpen={editing !== null} onClose={() => setEditing(null)} title={editing?.id ? t('common.edit') : t('providers.add')}
        footer={<Button loading={saving} disabled={!editing?.name || (editing.name?.length ?? 0) < 2} onClick={save}>{t('common.save')}</Button>}>
        {editing && (
          <div className="space-y-3">
            <Input label={t('common.name')} required value={editing.name ?? ''} onChange={(e) => setEditing({ ...editing, name: e.target.value })} />
            <Select label={t('cases.serviceType')} value={editing.type} onChange={(e) => setEditing({ ...editing, type: e.target.value })}>
              {SERVICE_TYPES.map((s) => <option key={s} value={s}>{t(`service.${s}`)}</option>)}
            </Select>
            <Select label={t('common.district')} value={editing.district_id ?? ''} onChange={(e) => setEditing({ ...editing, district_id: e.target.value })}>
              <option value="" />
              {districts.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
            </Select>
            <Input label={t('providers.phone')} value={editing.phone ?? ''} onChange={(e) => setEditing({ ...editing, phone: e.target.value })} />
            <Input label={t('providers.email')} type="email" value={editing.email ?? ''} onChange={(e) => setEditing({ ...editing, email: e.target.value })} />
            <Input label={t('providers.address')} value={editing.address ?? ''} onChange={(e) => setEditing({ ...editing, address: e.target.value })} />
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={editing.active ?? true} onChange={(e) => setEditing({ ...editing, active: e.target.checked })} />
              {t('providers.active')}
            </label>
          </div>
        )}
      </Modal>
    </>
  );
}
