import { useTranslation } from 'react-i18next';
import { KpiCard } from '../../../components/ui';
import { formatCount } from '../../../components/charts';

export interface KpiTileProps {
  label: string;
  value: number | null;
  target?: number | null;
  baseline?: number | null;
  unit?: string | null;
}

/** One indicator value, with its target and baseline when set. A hidden value shows as "<5". */
export function KpiTile({ label, value, target, baseline, unit }: KpiTileProps) {
  const { t } = useTranslation('core');
  const hints = [
    target != null ? `${t('indicators.target')}: ${formatCount(target)}` : t('indicators.noTarget'),
    baseline != null ? `${t('indicators.baseline')}: ${formatCount(baseline)}` : null,
  ].filter(Boolean);
  return (
    <KpiCard
      label={label}
      value={
        <>
          {value === null ? t('indicators.hiddenValue') : formatCount(value)}
          {unit && <span className="ml-1 text-sm font-normal text-stone-500">{unit}</span>}
        </>
      }
      hint={hints.join(' · ')}
    />
  );
}
