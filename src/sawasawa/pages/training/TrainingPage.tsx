import React from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Plus } from 'lucide-react';
import { Badge, Button, Card, Input, Modal, Select } from '../../../components/ui';
import { toast } from '../../../lib/toast';
import { reportError } from '../../../lib/errorReporting';
import { useSsc } from '../../SscContext';
import { applyToCycle, listCycles, saveCycle } from '../../data/api';
import { CYCLE_TYPES } from '../../data/types';
import { Loadable, PageHeader, Table, errorText, formatDate, useLoad } from '../../ui';

export default function TrainingPage() {
  const { t, i18n } = useTranslation('sawasawa');
  const { access, champion } = useSsc();
  const state = useLoad(listCycles, []);
  const [open, setOpen] = React.useState(false);
  const [form, setForm] = React.useState({ title: '', type: access.isCoordinator ? 'initial' : 'advanced_leadership', start_date: '', end_date: '', venue: '', pass_mark: '60' });
  const [saving, setSaving] = React.useState(false);
  const types = CYCLE_TYPES.filter((x) => access.isCoordinator || x === 'advanced_leadership');

  async function create() {
    setSaving(true);
    try {
      await saveCycle({ title: form.title, type: form.type, start_date: form.start_date, end_date: form.end_date, venue: form.venue || null, pass_mark: Number(form.pass_mark) });
      setOpen(false);
      state.reload();
    } catch (err) {
      reportError(err, { context: 'sawasawa:createCycle' });
      toast.error(errorText(err, t('common.saveFailed')));
    } finally {
      setSaving(false);
    }
  }

  async function apply(cycleId: string) {
    if (!champion) return;
    try {
      await applyToCycle(cycleId, champion.id);
      toast.success(t('training.applied'));
    } catch (err) {
      toast.error(errorText(err, t('common.saveFailed')));
    }
  }

  return (
    <>
      <PageHeader title={t('training.title')} actions={access.canManageTraining && <Button onClick={() => setOpen(true)}><Plus className="h-4 w-4" />{t('training.newCycle')}</Button>} />
      <Loadable state={state}>
        {(cycles) => (
          <Card>
            <Table
              empty={t('training.empty')}
              head={[t('training.cycle'), t('training.type'), t('training.dates'), t('training.status'), '']}
              rows={cycles.map((c) => [
                <Link key="t" className="text-primary font-medium" to={`/sawasawa/training/${c.id}`}>{c.title}</Link>,
                t(`cycleType.${c.type}`),
                `${formatDate(c.start_date, i18n.language)} – ${formatDate(c.end_date, i18n.language)}`,
                <Badge key="s">{t(`cycleStatus.${c.status}`)}</Badge>,
                champion && c.status === 'applications_open'
                  ? <Button key="a" size="sm" variant="secondary" onClick={() => apply(c.id)}>{t('training.apply')}</Button>
                  : null,
              ])}
            />
          </Card>
        )}
      </Loadable>
      <Modal isOpen={open} onClose={() => setOpen(false)} title={t('training.newCycle')}
        footer={<Button loading={saving} disabled={!form.title || !form.start_date || !form.end_date || form.end_date < form.start_date} onClick={create}>{t('common.save')}</Button>}>
        <div className="space-y-3">
          <Input label={t('training.cycle')} required value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} />
          <Select label={t('training.type')} value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value })}>
            {types.map((x) => <option key={x} value={x}>{t(`cycleType.${x}`)}</option>)}
          </Select>
          <div className="grid gap-3 sm:grid-cols-2">
            <Input type="date" label={t('training.start')} required value={form.start_date} onChange={(e) => setForm({ ...form, start_date: e.target.value })} />
            <Input type="date" label={t('training.end')} required value={form.end_date} min={form.start_date} onChange={(e) => setForm({ ...form, end_date: e.target.value })} />
          </div>
          <Input label={t('training.venue')} value={form.venue} onChange={(e) => setForm({ ...form, venue: e.target.value })} />
          <Input type="number" min={0} max={100} label={t('training.passMark')} value={form.pass_mark} onChange={(e) => setForm({ ...form, pass_mark: e.target.value })} />
        </div>
      </Modal>
    </>
  );
}
