import React from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Card, Input } from '../../components/ui';
import { toast } from '../../lib/toast';
import { getSetting, setSetting } from '../data/api';
import { DEFAULT_STOP_TYPES } from '../data/logic';
import { RESPONSE_TYPES } from '../data/types';
import { Loadable, PageHeader, errorText, useLoad } from '../ui';

/** Coordinator settings. Every change is audited by the database. */
export default function SettingsPage() {
  const { t } = useTranslation('sawasawa');
  const state = useLoad(async () => ({
    stopTypes: await getSetting<string[]>('rr_stop_types', DEFAULT_STOP_TYPES),
    window: Number(await getSetting<number>('retention_window_days', 90)),
    grace: Number(await getSetting<number>('backdate_grace_hours', 24)),
  }), []);
  const [draft, setDraft] = React.useState<{ stopTypes: string[]; window: number; grace: number } | null>(null);
  const [saving, setSaving] = React.useState(false);

  async function save(current: { stopTypes: string[]; window: number; grace: number }) {
    setSaving(true);
    try {
      if (current.stopTypes.length === 0) throw new Error(t('settings.needOne'));
      await setSetting('rr_stop_types', current.stopTypes);
      await setSetting('retention_window_days', current.window);
      await setSetting('backdate_grace_hours', current.grace);
      toast.success(t('common.saved'));
      setDraft(null);
      state.reload();
    } catch (err) {
      toast.error(err instanceof Error && err.message === t('settings.needOne') ? err.message : errorText(err, t('common.saveFailed')));
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <PageHeader title={t('settings.title')} description={t('settings.intro')} />
      <Loadable state={state}>
        {(saved) => {
          const v = draft ?? saved;
          return (
            <Card className="space-y-5 max-w-2xl">
              <fieldset>
                <legend className="font-medium text-stone-800">{t('settings.stopTypes')}</legend>
                <p className="text-sm text-stone-500 mb-2">{t('settings.stopTypesHelp')}</p>
                {RESPONSE_TYPES.map((r) => (
                  <label key={r} className="flex items-center gap-2 text-sm">
                    <input type="checkbox" checked={v.stopTypes.includes(r)}
                      onChange={(e) => setDraft({ ...v, stopTypes: e.target.checked ? [...v.stopTypes, r] : v.stopTypes.filter((x) => x !== r) })} />
                    {t(`response.${r}`)}
                  </label>
                ))}
              </fieldset>
              <Input type="number" min={7} max={365} label={t('settings.window')} helperText={t('settings.windowHelp')} value={v.window}
                onChange={(e) => setDraft({ ...v, window: Number(e.target.value) })} />
              <Input type="number" min={1} max={720} label={t('settings.grace')} helperText={t('settings.graceHelp')} value={v.grace}
                onChange={(e) => setDraft({ ...v, grace: Number(e.target.value) })} />
              <Button loading={saving} disabled={!draft} onClick={() => save(v)}>{t('common.save')}</Button>
            </Card>
          );
        }}
      </Loadable>
    </>
  );
}
