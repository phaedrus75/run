import React, { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import Svg, { Circle, Line, Path } from 'react-native-svg';
import { colors, radius, spacing, typography } from '../theme/colors';
import { average, displayMetric, metrics, nightlyComparison, trend, type MetricKey, type Report } from '../services/ouraAnalysis';
import type { Period } from '../services/oura';

const teal = '#285E58';
const dateLabel = (day: string) => new Date(`${day}T12:00:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

// Break the line at missing readings. A single reading is still visible as a dot.
export function OuraChart({ values, selected, select, label }: {
  values: (number | null)[]; selected?: number; select?: (index: number) => void; label: string;
}) {
  const [width, setWidth] = useState(0);
  const valid = values.filter((n): n is number => n != null);
  if (!valid.length) return <Text style={styles.note}>No readings for this period.</Text>;
  const low = Math.min(...valid);
  const high = Math.max(...valid);
  const x = (i: number) => 6 + (width - 12) * i / Math.max(1, values.length - 1);
  const y = (value: number) => high === low ? 58 : 104 - 92 * (value - low) / (high - low);
  const points = values.map((n, i) => n == null ? '' : `${values[i - 1] == null ? 'M' : 'L'}${x(i)},${y(n)}`).join(' ');
  const mean = average(values).mean!;
  return (
    <Pressable onLayout={e => setWidth(e.nativeEvent.layout.width)} style={{ height: 116 }}
      accessibilityLabel={label} accessibilityRole={select ? 'adjustable' : 'image'}
      accessibilityActions={select ? [{ name: 'increment' }, { name: 'decrement' }] : undefined}
      onAccessibilityAction={e => select?.(Math.min(values.length - 1, Math.max(0,
        (selected ?? 0) + (e.nativeEvent.actionName === 'increment' ? 1 : -1))))}
      onPress={select ? e => {
        const position = Math.max(0, Math.min(1, (e.nativeEvent.locationX - 6) / Math.max(1, width - 12)));
        select(Math.round(position * (values.length - 1)));
      } : undefined}>
      {width > 12 && (
        <Svg width={width} height={116} pointerEvents="none">
          <Line x1={0} x2={width} y1={y(mean)} y2={y(mean)} stroke={colors.secondary} strokeDasharray="4 4" />
          {selected != null && <Line x1={x(selected)} x2={x(selected)} y1={3} y2={113} stroke={colors.primaryDark} />}
          <Path d={points} stroke={teal} strokeWidth={2} fill="none" />
          {values.map((n, i) => n != null && (values.length <= 180 || selected === i ||
            (values[i - 1] == null && values[i + 1] == null)) && (
            <Circle key={i} cx={x(i)} cy={y(n)} r={i === selected ? 5 : values.length > 30 ? 1.6 : 3}
              fill={i === selected ? colors.primaryDark : teal} />
          ))}
        </Svg>
      )}
    </Pressable>
  );
}

export function OuraTrends({ report, metric, end, day, period, select }: {
  report: Report; metric: MetricKey; end: string; day: string; period: Period; select: (day: string) => void;
}) {
  const { series, current, previous, change } = trend(report, metric, end, period);
  const index = series.findIndex(point => point.day === day);
  const format = (n: number | null) => displayMetric(metric, n);
  const label = metrics[metric][0];
  const selected = format(series[index]?.value ?? null);
  const values = series.map(p => p.value);
  const valid = values.filter((v): v is number => v != null);
  return (
    <View style={styles.panel}>
      <View style={styles.row}>
        <Text style={styles.label}>{label}</Text>
        <Text style={styles.number}>{selected}</Text>
      </View>
      <OuraChart values={values} label={`${label}, ${dateLabel(day)}, ${selected}`} selected={index}
        select={i => select(series[i].day)} />
      <View style={styles.row}>
        <Text style={styles.note}>{dateLabel(series[0].day)}</Text>
        <Text style={styles.note}>{dateLabel(end)}</Text>
      </View>
      {!!valid.length && <Text style={styles.note}>Tap a day · Range {format(Math.min(...valid))} – {format(Math.max(...valid))}</Text>}
      <View style={styles.summary}>
        {([['Average', current], ['Previous', previous]] as const).map(([title, stats]) => (
          <View key={title} style={styles.cell}>
            <Text style={styles.note}>{title}</Text>
            <Text style={styles.stat}>{format(stats.mean)}</Text>
            <Text style={styles.note}>{stats.count}/{period} days</Text>
          </View>
        ))}
        <View style={styles.cell}>
          <Text style={styles.note}>Change</Text>
          <Text style={styles.stat}>{change == null ? '—' : change === 0 ? 'Unchanged'
            : `${change > 0 ? '+' : '−'}${format(Math.abs(change))}`}</Text>
        </View>
      </View>
      <Text style={styles.note}>
        {change == null ? 'Change needs readings on at least half the days in both periods.'
          : `Compared with the preceding ${period} days. The dashed line marks the current average.`}
      </Text>
    </View>
  );
}

function Choice<T extends string>({ options, current, change }: {
  options: [T, string][]; current: T; change: (value: T) => void;
}) {
  return (
    <View style={styles.choices}>
      {options.map(([key, label]) => (
        <Pressable key={key} accessibilityRole="button" accessibilityState={{ selected: current === key }}
          onPress={() => change(key)} style={[styles.option, current === key && styles.chosen]}>
          <Text style={styles.optionText}>{label}</Text>
        </Pressable>
      ))}
    </View>
  );
}

export function OuraPatterns({ report, end, period }: { report: Report; end: string; period: Period }) {
  const [factor, setFactor] = useState<'duration' | 'steps' | 'stress'>('duration');
  const [outcome, setOutcome] = useState<'hrv' | 'pulse' | 'readiness'>('hrv');
  const pair = nightlyComparison(report, end, period, factor, outcome);
  return (
    <View style={styles.panel}>
      <Text style={styles.stat}>Compare your nights</Text>
      <Text style={styles.note}>Group nights by sleep length or by the preceding day’s steps or high stress time.</Text>
      <Choice current={factor} change={setFactor} options={[['duration', 'Sleep'], ['steps', 'Steps'], ['stress', 'Stress']]} />
      <Text style={styles.note}>Compare averages for {metrics[outcome][0]}</Text>
      <Choice current={outcome} change={setOutcome} options={[['hrv', 'HRV'], ['pulse', 'Pulse'], ['readiness', 'Readiness']]} />
      {pair ? (
        <>
          <Text style={styles.note}>Your median: {displayMetric(factor, pair.median)}{factor === 'steps' ? ' steps' : ''}</Text>
          {([['Below median', pair.below], ['At or above', pair.above]] as const).map(([name, stats]) => (
            <View key={name} style={styles.row}>
              <Text style={styles.label}>{name} · {stats.count} nights</Text>
              <Text style={styles.stat}>{displayMetric(outcome, stats.mean)}</Text>
            </View>
          ))}
          <Text style={styles.note}>This compares nights with both readings. It cannot establish a cause.</Text>
        </>
      ) : <Text style={styles.note}>This comparison needs at least five nights in each group. Try a longer period or another metric.</Text>}
    </View>
  );
}

const styles = StyleSheet.create({
  choices: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs },
  option: { flexGrow: 1, borderRadius: radius.md, padding: 12, alignItems: 'center', borderWidth: 1, borderColor: 'transparent' },
  chosen: { borderColor: teal, backgroundColor: colors.surface },
  optionText: { color: teal, fontWeight: '600', fontSize: typography.sizes.sm },
  panel: { backgroundColor: '#EDF5F1', padding: spacing.md, gap: spacing.sm, borderRadius: radius.lg },
  row: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: spacing.sm },
  summary: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, paddingVertical: spacing.sm },
  cell: { flex: 1, minWidth: 76, gap: spacing.xs },
  label: { flex: 1, color: teal, fontSize: typography.sizes.md, fontWeight: '600' },
  number: { color: teal, fontSize: typography.sizes.xl, fontWeight: '600', fontVariant: ['tabular-nums'] },
  stat: { color: teal, fontSize: typography.sizes.md, fontWeight: '600' },
  note: { color: colors.textSecondary, fontSize: typography.sizes.xs, lineHeight: 17 },
});
