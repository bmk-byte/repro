import React from 'react';
import { useTranslation } from 'react-i18next';
import { Badge, Button, Card, Input, Select } from '../../components/ui';
import { toast } from '../../lib/toast';
import { useSsc } from '../SscContext';
import { myRegistrationRequests, requestToJoin } from '../data/api';
import { Loadable, PageHeader, errorText, formatDate, useLoad } from '../ui';

/** For signed-in people without a Sawa Sawa role: ask the partner supervisor to join as an SSC. */
export default function JoinPage() {
  const { t, i18n } = useTranslation('sawasawa');
  const { userId, organisations, districts, orgName } = useSsc();
  const state = useLoad(() => myRegistrationRequests(userId), [userId]);
  const [form, setForm] = React.useState({ organisation_id: '', full_name: '', phone: '', district_id: '' });
  const [saving, setSaving] = React.useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      await requestToJoin({ ...form, phone: form.phone || undefined, district_id: form.district_id || null });
      toast.success(t('join.sent'));
      state.reload();
    } catch (err) {
      toast.error(errorText(err, t('common.saveFailed')));
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <PageHeader title={t('join.title')} description={t('join.intro')} />
      <Loadable state={state}>
        {(requests) => {
          const pending = requests.some((r) => r.status === 'pending');
          return (
            <div className="grid gap-4 md:grid-cols-2">
              {!pending && (
                <Card>
                  <form onSubmit={submit} className="space-y-3">
                    <Input label={t('common.name')} required value={form.full_name} maxLength={200} onChange={(e) => setForm({ ...form, full_name: e.target.value })} />
                    <Select label={t('common.organisation')} required value={form.organisation_id} onChange={(e) => setForm({ ...form, organisation_id: e.target.value })}>
                      <option value="" />
                      {organisations.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
                    </Select>
                    <Select label={t('common.district')} value={form.district_id} onChange={(e) => setForm({ ...form, district_id: e.target.value })}>
                      <option value="" />
                      {districts.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                    </Select>
                    <Input label={t('providers.phone')} value={form.phone} maxLength={40} onChange={(e) => setForm({ ...form, phone: e.target.value })} />
                    <Button type="submit" loading={saving} disabled={form.full_name.trim().length < 2 || !form.organisation_id}>{t('join.send')}</Button>
                  </form>
                </Card>
              )}
              {requests.length > 0 && (
                <Card>
                  <h3 className="font-semibold mb-2">{t('join.yourRequests')}</h3>
                  <ul className="space-y-2 text-sm">
                    {requests.map((r) => (
                      <li key={r.id}>
                        {orgName(r.organisation_id)} · {formatDate(r.created_at, i18n.language)} · <Badge>{t(`join.status.${r.status}`)}</Badge>
                        {r.review_note && <span className="block text-stone-500">{r.review_note}</span>}
                      </li>
                    ))}
                  </ul>
                </Card>
              )}
            </div>
          );
        }}
      </Loadable>
    </>
  );
}
