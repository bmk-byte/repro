import React from 'react';
import { useTranslation } from 'react-i18next';
import { Plus } from 'lucide-react';
import { Badge, Button, Card, Input, Modal, Select, Tabs } from '../../components/ui';
import { toast } from '../../lib/toast';
import { useSsc } from '../SscContext';
import { createPartnership, createResource, listChampions, listEntities, listPartnerships, listResources, saveEntity } from '../data/api';
import { COUNTERPART_TYPES, ENTITY_STATUSES, type Entity } from '../data/types';
import { Loadable, PageHeader, Table, errorText, formatDate, today, useLoad } from '../ui';

type Form = Record<string, string | boolean>;

/** Entities, partnerships and resources mobilised (brief §2.5). */
export default function SustainabilityPage() {
  const { t, i18n } = useTranslation('sawasawa');
  const { access, orgName, districts, districtName } = useSsc();
  const [tab, setTab] = React.useState('entities');
  const [form, setForm] = React.useState<Form | null>(null);
  const [saving, setSaving] = React.useState(false);
  const state = useLoad(async () => {
    const [entities, partnerships, resources, champions] = await Promise.all([listEntities(), listPartnerships(), listResources(), listChampions()]);
    return { entities, partnerships, resources, champions };
  }, []);
  const canWrite = access.isCoordinator || access.isProgrammeOfficer || access.supervisedOrgs.length > 0;
  const writableOrgs = (all: string[]) => (access.isCoordinator || access.isProgrammeOfficer ? all : access.supervisedOrgs);

  async function save(entities: Entity[]) {
    if (!form) return;
    setSaving(true);
    try {
      const f = form as Record<string, string>;
      if (tab === 'entities') {
        await saveEntity({ id: f.id || undefined, name: f.name, organisation_id: f.organisation_id, district_id: f.district_id || null, status: f.status, status_since: f.status_since });
      } else if (tab === 'partnerships') {
        await createPartnership({
          organisation_id: f.organisation_id, entity_id: f.holder_kind === 'entity' ? f.holder : null, champion_id: f.holder_kind === 'champion' ? f.holder : null,
          counterpart: f.counterpart, counterpart_type: f.counterpart_type, partnership_type: f.partnership_type, start_date: f.start_date,
        });
      } else {
        const entity = entities.find((e) => e.id === f.entity_id);
        await createResource({
          organisation_id: entity?.organisation_id, entity_id: f.entity_id, received_on: f.received_on, type: f.type,
          amount: Number(f.amount), currency: f.currency.toUpperCase(), amount_ugx: f.currency.toUpperCase() === 'UGX' ? null : (f.amount_ugx ? Number(f.amount_ugx) : null),
          source: f.source, outside_core_funding: form.outside_core_funding !== false,
        });
      }
      setForm(null);
      state.reload();
    } catch (err) {
      toast.error(errorText(err, t('common.saveFailed')));
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <PageHeader title={t('sustainability.title')}
        actions={canWrite && <Button onClick={() => setForm(
          tab === 'entities' ? { status: 'informal', status_since: today(), organisation_id: access.supervisedOrgs[0] ?? '' }
          : tab === 'partnerships' ? { holder_kind: 'entity', counterpart_type: 'local_government', start_date: today() }
          : { type: 'cash', currency: 'UGX', received_on: today(), outside_core_funding: true },
        )}><Plus className="h-4 w-4" />{t(`sustainability.add.${tab}`)}</Button>} />
      <Tabs className="mb-4" activeId={tab} onChange={setTab} tabs={[
        { id: 'entities', label: t('sustainability.entities') },
        { id: 'partnerships', label: t('sustainability.partnerships') },
        { id: 'resources', label: t('sustainability.resources') },
      ]} />
      <Loadable state={state}>
        {(d) => {
          const entityName = new Map(d.entities.map((e) => [e.id, e.name]));
          const championName = new Map(d.champions.map((c) => [c.id, c.full_name]));
          const orgIds = [...new Set([...d.entities.map((e) => e.organisation_id), ...access.supervisedOrgs])];
          const f = (form ?? {}) as Record<string, string>;
          return (
            <>
              <Card>
                {tab === 'entities' && (
                  <Table empty={t('sustainability.noEntities')}
                    head={[t('common.name'), t('common.organisation'), t('common.district'), t('sustainability.status'), t('sustainability.since'), '']}
                    rows={d.entities.map((e) => [e.name, orgName(e.organisation_id), districtName(e.district_id),
                      <Badge key="s" tone={e.status === 'informal' ? 'neutral' : 'success'}>{t(`entityStatus.${e.status}`)}</Badge>,
                      formatDate(e.status_since, i18n.language),
                      canWrite ? <Button key="e" size="sm" variant="ghost" onClick={() => setForm({ ...e, district_id: e.district_id ?? '' })}>{t('common.edit')}</Button> : null])} />
                )}
                {tab === 'partnerships' && (
                  <Table empty={t('sustainability.noPartnerships')}
                    head={[t('sustainability.holder'), t('sustainability.counterpart'), t('sustainability.counterpartType'), t('sustainability.partnershipType'), t('sustainability.start')]}
                    rows={d.partnerships.map((p) => [p.entity_id ? entityName.get(p.entity_id) : championName.get(p.champion_id ?? ''), p.counterpart,
                      t(`counterpart.${p.counterpart_type}`), p.partnership_type, formatDate(p.start_date, i18n.language)])} />
                )}
                {tab === 'resources' && (
                  <Table empty={t('sustainability.noResources')}
                    head={[t('common.date'), t('sustainability.entity'), t('sustainability.resourceType'), t('sustainability.amount'), t('sustainability.amountUgx'), t('sustainability.source'), t('sustainability.outsideCore')]}
                    rows={d.resources.map((r) => [formatDate(r.received_on, i18n.language), entityName.get(r.entity_id) ?? '—', t(`resourceType.${r.type}`),
                      `${Number(r.amount).toLocaleString(i18n.language)} ${r.currency}`,
                      r.amount_ugx !== null ? Number(r.amount_ugx).toLocaleString(i18n.language) : <Badge key="u" tone="warning">{t('sustainability.needsUgx')}</Badge>,
                      r.source, r.outside_core_funding ? t('common.yes') : t('common.no')])} />
                )}
              </Card>
              <Modal isOpen={form !== null} onClose={() => setForm(null)} title={t(`sustainability.add.${tab}`)}
                footer={<Button loading={saving} onClick={() => save(d.entities)}>{t('common.save')}</Button>}>
                {form && tab === 'entities' && (
                  <div className="space-y-3">
                    <Input label={t('common.name')} required value={f.name ?? ''} onChange={(e) => setForm({ ...form, name: e.target.value })} />
                    <Select label={t('common.organisation')} value={f.organisation_id} onChange={(e) => setForm({ ...form, organisation_id: e.target.value })} disabled={!!f.id}>
                      <option value="" />
                      {writableOrgs(orgIds.length ? orgIds : access.supervisedOrgs).map((o) => <option key={o} value={o}>{orgName(o)}</option>)}
                    </Select>
                    <Select label={t('common.district')} value={f.district_id ?? ''} onChange={(e) => setForm({ ...form, district_id: e.target.value })}>
                      <option value="" />
                      {districts.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                    </Select>
                    <Select label={t('sustainability.status')} value={f.status} onChange={(e) => setForm({ ...form, status: e.target.value })}>
                      {ENTITY_STATUSES.map((s) => <option key={s} value={s}>{t(`entityStatus.${s}`)}</option>)}
                    </Select>
                    <Input type="date" label={t('sustainability.since')} value={f.status_since} max={today()} onChange={(e) => setForm({ ...form, status_since: e.target.value })} />
                  </div>
                )}
                {form && tab === 'partnerships' && (
                  <div className="space-y-3">
                    <Select label={t('sustainability.holderKind')} value={f.holder_kind} onChange={(e) => setForm({ ...form, holder_kind: e.target.value, holder: '' })}>
                      <option value="entity">{t('sustainability.entity')}</option>
                      <option value="champion">{t('training.champion')}</option>
                    </Select>
                    <Select label={t('sustainability.holder')} value={f.holder ?? ''} onChange={(e) => {
                      const org = f.holder_kind === 'entity' ? d.entities.find((x) => x.id === e.target.value)?.organisation_id : d.champions.find((x) => x.id === e.target.value)?.organisation_id;
                      setForm({ ...form, holder: e.target.value, organisation_id: org ?? '' });
                    }}>
                      <option value="" />
                      {(f.holder_kind === 'entity' ? d.entities.map((x) => [x.id, x.name]) : d.champions.map((x) => [x.id, x.full_name])).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
                    </Select>
                    <Input label={t('sustainability.counterpart')} required value={f.counterpart ?? ''} onChange={(e) => setForm({ ...form, counterpart: e.target.value })} />
                    <Select label={t('sustainability.counterpartType')} value={f.counterpart_type} onChange={(e) => setForm({ ...form, counterpart_type: e.target.value })}>
                      {COUNTERPART_TYPES.map((c) => <option key={c} value={c}>{t(`counterpart.${c}`)}</option>)}
                    </Select>
                    <Input label={t('sustainability.partnershipType')} required value={f.partnership_type ?? ''} placeholder="MOU" onChange={(e) => setForm({ ...form, partnership_type: e.target.value })} />
                    <Input type="date" label={t('sustainability.start')} value={f.start_date} onChange={(e) => setForm({ ...form, start_date: e.target.value })} />
                  </div>
                )}
                {form && tab === 'resources' && (
                  <div className="space-y-3">
                    <Select label={t('sustainability.entity')} value={f.entity_id ?? ''} onChange={(e) => setForm({ ...form, entity_id: e.target.value })}>
                      <option value="" />
                      {d.entities.filter((x) => writableOrgs(orgIds).includes(x.organisation_id)).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                    </Select>
                    <Input type="date" label={t('common.date')} value={f.received_on} max={today()} onChange={(e) => setForm({ ...form, received_on: e.target.value })} />
                    <Select label={t('sustainability.resourceType')} value={f.type} onChange={(e) => setForm({ ...form, type: e.target.value })}>
                      <option value="cash">{t('resourceType.cash')}</option>
                      <option value="in_kind">{t('resourceType.in_kind')}</option>
                    </Select>
                    <div className="grid gap-3 grid-cols-[1fr_6rem]">
                      <Input type="number" min={0} label={t('sustainability.amount')} value={f.amount ?? ''} onChange={(e) => setForm({ ...form, amount: e.target.value })} />
                      <Input label={t('sustainability.currency')} maxLength={3} value={f.currency} onChange={(e) => setForm({ ...form, currency: e.target.value })} />
                    </div>
                    {f.currency?.toUpperCase() !== 'UGX' && (
                      <Input type="number" min={0} label={t('sustainability.amountUgx')} helperText={t('sustainability.ugxHelp')} value={f.amount_ugx ?? ''} onChange={(e) => setForm({ ...form, amount_ugx: e.target.value })} />
                    )}
                    <Input label={t('sustainability.source')} required value={f.source ?? ''} onChange={(e) => setForm({ ...form, source: e.target.value })} />
                    <label className="flex items-center gap-2 text-sm">
                      <input type="checkbox" checked={form.outside_core_funding !== false} onChange={(e) => setForm({ ...form, outside_core_funding: e.target.checked })} />
                      {t('sustainability.outsideCore')}
                    </label>
                  </div>
                )}
              </Modal>
            </>
          );
        }}
      </Loadable>
    </>
  );
}
