import { useTranslation } from 'react-i18next';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { CHART_AXIS_COLOR, CHART_COLORS, CHART_GRID_COLOR } from '../../../lib/chartColors';
import { ChartTooltipContent, formatCount } from '../../../components/charts';
import type { IndicatorCell } from '../api';

/** Indicator values per period. Hidden values are drawn as gaps and say so in the tooltip. */
export function TimeSeries({ data, valueLabel }: { data: IndicatorCell[]; valueLabel: string }) {
  const { t } = useTranslation('core');
  return (
    <ResponsiveContainer width="100%" height={260}>
      <BarChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
        <CartesianGrid stroke={CHART_GRID_COLOR} vertical={false} />
        <XAxis dataKey="label" tick={{ fill: CHART_AXIS_COLOR, fontSize: 12 }} tickLine={false} axisLine={false} />
        <YAxis allowDecimals={false} tick={{ fill: CHART_AXIS_COLOR, fontSize: 12 }} tickLine={false} axisLine={false} width={40} />
        <Tooltip
          cursor={{ fill: 'rgba(0,0,0,0.04)' }}
          content={({ active, payload }) => {
            if (!active || !payload?.length) return null;
            const cell = payload[0].payload as IndicatorCell;
            return (
              <ChartTooltipContent
                title={cell.label}
                rows={[{ label: valueLabel, value: cell.value === null ? t('indicators.hiddenValue') : formatCount(cell.value) }]}
              />
            );
          }}
        />
        <Bar dataKey="value" fill={CHART_COLORS.primary} radius={[4, 4, 0, 0]} isAnimationActive={false} />
      </BarChart>
    </ResponsiveContainer>
  );
}
