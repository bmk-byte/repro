import React from 'react';
import { useTranslation } from 'react-i18next';
import { Plus } from 'lucide-react';
import { Badge, Button, Card, Input, Modal, Select, Textarea } from '../../components/ui';
import FileAttachments from '../../core/files/FileAttachments';
import { toast } from '../../lib/toast';
import { useSsc } from '../SscContext';
import { createPlan, listPlans, planEvents, reviewPlan, updatePlan } from '../data/api';
import type { Plan } from '../data/types';
import { Loadable, PageHeader, Table, errorText, formatDate, formatDateTime, useLoad } from '../ui';

const TONE = { draft: 'neutral', submitted: 'info', approved: 'success', returned: 'warning' } as const;

/** Partner implementation plans: supervisors submit, coordinators approve or return (brief §2.6). */
export default function PlansPage() {
  const { t, i18n } = useTranslation('sawasawa');
  const { access, orgName } = useSsc();
  const state = useLoad(listPlans, []);
  const [creating, setCreating] = React.useState<{ organisation_id: string; title: string; period_start: string; period_end: string } | null>(null);
  const [open, setOpen] = React.useState<Plan | null>(null);
  const [comment, setComment] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const events = useLoad(async () => (open ? planEvents(open.id) : []), [open?.id]);

  const run = async (fn: () => Promise<unknown>, ok: string) => {
    setBusy(true);
    try {
      await fn();
      toast.success(ok);
      setOpen(null);
      setCreating(null);
      setComment('');
      state.reload();
    } catch (err) {
      toast.error(errorText(err, t('common.saveFailed')));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <PageHeader title={t('plans.title')}
        actions={access.supervisedOrgs.length > 0 && (
          <Button onClick={() => setCreating({ organisation_id: access.supervisedOrgs[0], title: '', period_start: '', period_end: '' })}><Plus className="h-4 w-4" />{t('plans.new')}</Button>
        )} />
      <Loadable state={state}>
        {(plans) => (
          <Card>
            <Table empty={t('plans.empty')}
              head={[t('plans.plan'), t('common.organisation'), t('plans.period'), t('plans.status'), '']}
              rows={plans.map((p) => [
                p.title, orgName(p.organisation_id), `${formatDate(p.period_start, i18n.language)} – ${formatDate(p.period_end, i18n.language)}`,
                <Badge key="s" tone={TONE[p.status]}>{t(`planStatus.${p.status}`)}</Badge>,
                <Button key="o" size="sm" variant="ghost" onClick={() => setOpen(p)}>{t('common.open')}</Button>,
              ])} />
          </Card>
        )}
      </Loadable>

      <Modal isOpen={creating !== null} onClose={() => setCreating(null)} title={t('plans.new')}
        footer={creating && <Button loading={busy} disabled={!creating.title || !creating.period_start || !creating.period_end}
          onClick={() => run(() => createPlan(creating), t('plans.created'))}>{t('common.save')}</Button>}>
        {creating && (
          <div className="space-y-3">
            {access.supervisedOrgs.length > 1 && (
              <Select label={t('common.organisation')} value={creating.organisation_id} onChange={(e) => setCreating({ ...creating, organisation_id: e.target.value })}>
                {access.supervisedOrgs.map((o) => <option key={o} value={o}>{orgName(o)}</option>)}
              </Select>
            )}
            <Input label={t('plans.plan')} required value={creating.title} onChange={(e) => setCreating({ ...creating, title: e.target.value })} />
            <div className="grid gap-3 sm:grid-cols-2">
              <Input type="date" label={t('plans.start')} value={creating.period_start} onChange={(e) => setCreating({ ...creating, period_start: e.target.value })} />
              <Input type="date" label={t('plans.end')} value={creating.period_end} min={creating.period_start} onChange={(e) => setCreating({ ...creating, period_end: e.target.value })} />
            </div>
            <p className="text-xs text-stone-500">{t('plans.attachAfter')}</p>
          </div>
        )}
      </Modal>

      <Modal isOpen={open !== null} onClose={() => setOpen(null)} title={open?.title ?? ''} size="lg">
        {open && (
          <div className="space-y-4">
            <div className="text-sm text-stone-600">
              {orgName(open.organisation_id)} · <Badge tone={TONE[open.status]}>{t(`planStatus.${open.status}`)}</Badge>
              {open.review_comment && <p className="mt-2 rounded bg-stone-50 p-2">{open.review_comment}</p>}
            </div>
            <FileAttachments module="sawasawa" organisationId={open.organisation_id} entityType="plan" entityId={open.id}
              readOnly={!access.supervisedOrgs.includes(open.organisation_id) || !['draft', 'returned'].includes(open.status)} />
            {access.supervisedOrgs.includes(open.organisation_id) && ['draft', 'returned'].includes(open.status) && (
              <Button loading={busy} onClick={() => run(() => updatePlan(open.id, { status: 'submitted' }), t('plans.submitted'))}>{t('plans.submit')}</Button>
            )}
            {access.isCoordinator && open.status === 'submitted' && (
              <div className="space-y-2">
                <Textarea label={t('plans.comment')} helperText={t('plans.commentHelp')} value={comment} onChange={(e) => setComment(e.target.value)} />
                <div className="flex gap-2">
                  <Button loading={busy} onClick={() => run(() => reviewPlan(open.id, true, comment), t('plans.approved'))}>{t('plans.approve')}</Button>
                  <Button variant="secondary" loading={busy} disabled={comment.trim().length < 5} onClick={() => run(() => reviewPlan(open.id, false, comment), t('plans.returned'))}>{t('plans.return')}</Button>
                </div>
              </div>
            )}
            <div>
              <h4 className="font-medium text-stone-800 mb-2">{t('plans.history')}</h4>
              <Loadable state={events}>
                {(list) => (
                  <ol className="text-sm space-y-1">
                    {list.map((e) => <li key={e.id}><span className="text-stone-400">{formatDateTime(e.at, i18n.language)}</span> · {t(`planStatus.${e.to_status}`)}{e.comment ? ` — ${e.comment}` : ''}</li>)}
                  </ol>
                )}
              </Loadable>
            </div>
          </div>
        )}
      </Modal>
    </>
  );
}
