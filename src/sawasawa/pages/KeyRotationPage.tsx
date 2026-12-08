import React from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Card } from '../../components/ui';
import { reportError } from '../../lib/errorReporting';
import { rekeySurvivors, type RekeyResult } from '../data/api';
import { PageHeader } from '../ui';

/**
 * Step 3 of rotating SSC_FIELD_KEY (docs/security/sawasawa-review.md):
 * rewrites survivor records still on the previous key with the current one.
 * Runs in batches inside the ssc-survivor function; no name ever reaches
 * this page, only counts. Platform admins only (checked by the database).
 */
export default function KeyRotationPage() {
  const { t } = useTranslation('sawasawa');
  const [running, setRunning] = React.useState(false);
  const [total, setTotal] = React.useState<{ rekeyed: number; failed: number; changed: number } | null>(null);
  const [last, setLast] = React.useState<RekeyResult | null>(null);
  const [error, setError] = React.useState(false);
  const stop = React.useRef(false);

  async function run() {
    setRunning(true);
    setError(false);
    stop.current = false;
    const sum = { rekeyed: 0, failed: 0, changed: 0 };
    setTotal(sum);
    try {
      // Repeat until a batch finds nothing more it can do.
      for (let i = 0; i < 1000 && !stop.current; i++) {
        const r = await rekeySurvivors();
        sum.rekeyed += r.rekeyed;
        sum.failed += r.failed;
        sum.changed += r.changed;
        setTotal({ ...sum });
        setLast(r);
        if (r.remaining === 0 || r.rekeyed + r.changed === 0) break;
      }
    } catch (err) {
      reportError(err, { context: 'sawasawa:rekey', category: 'SECURITY' });
      setError(true);
    } finally {
      setRunning(false);
    }
  }

  return (
    <>
      <PageHeader title={t('keyRotation.title')} description={t('keyRotation.intro')} />
      <Card className="max-w-2xl space-y-4">
        <div className="flex gap-2">
          <Button onClick={() => void run()} loading={running}>{t('keyRotation.run')}</Button>
          {running && <Button variant="ghost" onClick={() => (stop.current = true)}>{t('keyRotation.stop')}</Button>}
        </div>
        {total && (
          <dl className="grid grid-cols-2 gap-2 text-sm">
            {last && <><dt className="text-stone-500">{t('keyRotation.version')}</dt><dd>{last.version}</dd></>}
            <dt className="text-stone-500">{t('keyRotation.rekeyed')}</dt><dd>{total.rekeyed}</dd>
            <dt className="text-stone-500">{t('keyRotation.changed')}</dt><dd>{total.changed}</dd>
            <dt className="text-stone-500">{t('keyRotation.failed')}</dt><dd>{total.failed}</dd>
            {last && <><dt className="text-stone-500">{t('keyRotation.remaining')}</dt><dd>{last.remaining}</dd></>}
          </dl>
        )}
        {!running && last && last.remaining === 0 && <p className="text-sm text-green-800">{t('keyRotation.done')}</p>}
        {!running && last && last.remaining > 0 && <p className="text-sm text-amber-800">{t('keyRotation.notDone', { count: last.remaining })}</p>}
        {error && <p className="text-sm text-red-800">{t('keyRotation.error')}</p>}
      </Card>
    </>
  );
}
