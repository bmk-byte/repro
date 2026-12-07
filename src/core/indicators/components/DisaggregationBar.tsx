import { useTranslation } from 'react-i18next';
import { RankedBarChart } from '../../../components/charts';
import type { IndicatorCell } from '../api';

/**
 * Indicator broken down by one dimension. Hidden cells are listed below the
 * chart rather than drawn, so a bar is never mistaken for a real zero.
 */
export function DisaggregationBar({ data, valueLabel }: { data: IndicatorCell[]; valueLabel: string }) {
  const { t } = useTranslation('core');
  const shown = data.filter((c) => c.value !== null).map((c) => ({ name: c.label, value: c.value as number }));
  const hidden = data.filter((c) => c.value === null);
  return (
    <div className="space-y-2">
      <RankedBarChart data={shown} valueLabel={valueLabel} emptyTitle={t('indicators.suppressed')} showPercent={false} />
      {hidden.length > 0 && (
        <p className="text-xs text-stone-500">
          {hidden.map((c) => c.label).join(', ')}: {t('indicators.hiddenValue')}
        </p>
      )}
    </div>
  );
}
