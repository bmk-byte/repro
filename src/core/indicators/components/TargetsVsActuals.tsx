import { useTranslation } from 'react-i18next';
import { formatCount } from '../../../components/charts';

/** Actual against target as a progress bar. Shows nothing useful without a target, and says so. */
export function TargetsVsActuals({ actual, target }: { actual: number | null; target: number | null }) {
  const { t } = useTranslation('core');
  if (target == null || target <= 0) return <p className="text-sm text-stone-500">{t('indicators.noTarget')}</p>;
  if (actual === null) return <p className="text-sm text-stone-500">{t('indicators.suppressed')}</p>;
  const pct = Math.round((actual / target) * 100);
  return (
    <div className="space-y-2">
      <div className="flex justify-between text-sm">
        <span>{t('indicators.actual')}: <strong>{formatCount(actual)}</strong></span>
        <span>{t('indicators.target')}: <strong>{formatCount(target)}</strong></span>
      </div>
      <div
        className="h-3 w-full rounded-full bg-stone-100"
        role="progressbar"
        aria-valuenow={Math.min(pct, 100)}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-label={t('indicators.targetsVsActuals')}
      >
        <div className="h-3 rounded-full bg-primary" style={{ width: `${Math.min(pct, 100)}%` }} />
      </div>
      <p className="text-xs text-stone-500">{pct}%</p>
    </div>
  );
}
