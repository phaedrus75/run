import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useJournalReading, useJournalSettings } from '../contexts/JournalHealthContext';
import type { JournalValues, StepDay } from '../services/journalHealth';
import { colors, radius, shadows, spacing, typography } from '../theme/colors';

export function sleepDuration(minutes: number) {
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

export function OuraScores({ scores }: { scores: JournalValues['ouraScores'] }) {
  const items = [
    ['Readiness', scores.readiness],
    ['Sleep', scores.sleep],
    ['Activity', scores.activity],
  ] as const;
  return (
    <View style={styles.scores}>
      {items.map(([label, value]) => (
        <View key={label} accessible accessibilityLabel={`${label}, ${value == null ? 'no score' : `${value} out of 100`}`}>
          <Text style={styles.caption}>{label}</Text>
          <Text style={styles.score}>{value ?? '—'}<Text style={styles.caption}> / 100</Text></Text>
        </View>
      ))}
    </View>
  );
}

export function StepsWeek({ days }: { days: StepDay[] }) {
  const total = days.reduce((sum, d) => sum + (d.steps ?? 0), 0);
  const peak = Math.max(1, ...days.map(d => d.steps ?? 0));
  return (
    <View>
      <Text style={styles.caption}>{total.toLocaleString()} steps from Monday through the selected day, including runs and walks.</Text>
      <View style={styles.chart}>
        {days.map(({ date, steps, today }) => (
          <View
            key={date.getTime()}
            style={styles.day}
            accessible
            accessibilityLabel={`${date.toLocaleDateString()}${today ? ', selected day' : ''}, ${
              steps == null ? 'no total' : `${steps.toLocaleString()} steps`
            }`}
          >
            <View style={styles.track}>
              {steps === 0 && <Text style={styles.zero}>0</Text>}
              {steps != null && steps > 0 && (
                <View style={[styles.bar, { height: Math.max(3, steps / peak * 40) }]} />
              )}
            </View>
            <Text style={[styles.caption, today && styles.today]}>
              {date.toLocaleDateString(undefined, { weekday: 'short' })}
            </Text>
          </View>
        ))}
      </View>
    </View>
  );
}

// Short enough for the start sheet. Never hold up a workout on a provider read.
export function TodayHealth({ refresh = 0, onPress, compact = false }: {
  refresh?: number; onPress: () => void; compact?: boolean;
}) {
  const settings = useJournalSettings();
  const surface = compact ? 'startSheet' : 'screen';
  const scores = useJournalReading('ouraScores', undefined, refresh, surface).reading?.value;
  const minutes = useJournalReading('sleep', undefined, refresh, surface).reading?.value;
  const steps = useJournalReading('steps', undefined, refresh, surface).reading?.value?.find(d => d.today)?.steps;
  if (!settings?.ready) return null;
  const items: string[] = [];
  if (minutes != null) items.push(`${sleepDuration(minutes)} asleep`);
  if (steps != null) items.push(`${steps.toLocaleString()} steps`);
  if (compact && scores?.readiness != null) items.unshift(`Oura Readiness ${scores.readiness}/100`);
  if (compact && !items.length) return null;
  return (
    <Pressable accessibilityRole="button" onPress={onPress}
      style={[styles.card, compact ? styles.compact : shadows.small]}>
      <View style={styles.row}>
        <Ionicons name="pulse-outline" size={20} color={colors.secondaryDark} />
        <Text style={[styles.heading, { flex: 1 }]}>{compact ? 'Before you start' : 'Health Center · Today'}</Text>
        <Ionicons name="chevron-forward" size={16} color={colors.textSecondary} />
      </View>
      {!!items.length && <Text style={styles.context}>{items.join(' · ')}</Text>}
      {!compact && scores && <><Text style={styles.caption}>Oura</Text><OuraScores scores={scores} /></>}
      {!compact && !scores && !items.length &&
        <Text style={styles.context}>Review your readings and manage Apple Health, Watch and Oura.</Text>}
    </Pressable>
  );
}

export function ActivityHealth({ start, kind }: { start: number; kind: 'run' | 'walk' }) {
  const sleep = useJournalReading('sleep', start).reading?.value;
  const steps = useJournalReading('steps', start).reading?.value?.find(d => d.today)?.steps;
  const strength = useJournalReading('strength', start).reading?.value;
  const resting = useJournalReading('restingHeartRate', start).reading?.value;
  const hrv = useJournalReading('hrv', start).reading?.value;
  const scores = useJournalReading('ouraScores', start).reading?.value;
  const before: string[] = [];
  if (sleep != null) before.push(`${sleepDuration(sleep)} asleep`);
  if (steps != null) before.push(`${steps.toLocaleString()} steps since midnight`);
  if (resting != null) before.push(`Resting heart rate ${resting} bpm`);
  if (hrv != null) before.push(`HRV ${hrv} ms`);
  if (strength) before.push(`${strength} strength ${strength === 1 ? 'session' : 'sessions'} since Monday`);
  // Day scores can change after the workout and have no measurement time.
  const daily: string[] = [];
  if (scores?.readiness != null) daily.push(`Readiness ${scores.readiness}/100`);
  if (scores?.sleep != null) daily.push(`Sleep ${scores.sleep}/100`);
  if (scores?.activity != null) daily.push(`Activity ${scores.activity}/100`);
  if (!before.length && !daily.length) return null;
  return (
    <View style={[styles.card, styles.compact]}>
      <Text style={styles.heading}>Health Center · {new Date(start).toLocaleDateString()}</Text>
      {!!before.length && <Text style={styles.context}>Before this {kind} · {before.join(' · ')}</Text>}
      {!!daily.length && <Text style={styles.context}>Oura for the day · {daily.join(' · ')}</Text>}
    </View>
  );
}

export function ReflectionHealth({ refresh }: { refresh: number }) {
  const sessions = useJournalReading('strength', undefined, refresh).reading?.value;
  const delta = useJournalReading('weight', undefined, refresh).reading?.value;
  const items: string[] = [];
  if (sessions) items.push(`${sessions} strength ${sessions === 1 ? 'session' : 'sessions'}`);
  if (delta != null) {
    items.push(delta === 0 ? 'Weight: no change' : `Weight change ${delta > 0 ? '+' : ''}${delta.toFixed(1)} lb`);
  }
  if (!items.length) return null;
  return <Text style={styles.line}>{items.join(' · ')} this week</Text>;
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: colors.surface, borderRadius: radius.lg,
    padding: spacing.md, marginBottom: spacing.md,
  },
  compact: { backgroundColor: '#EFF6F3', padding: spacing.sm, marginVertical: spacing.sm },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  context: { fontSize: typography.sizes.sm, lineHeight: 20, color: colors.text, marginTop: spacing.xs },
  heading: { color: colors.text, fontSize: typography.sizes.md, fontWeight: '600' },
  scores: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', gap: spacing.sm, marginTop: spacing.sm },
  score: { color: colors.text, fontSize: typography.sizes.xl, fontWeight: '600', fontVariant: ['tabular-nums'] },
  caption: { color: colors.textSecondary, fontSize: typography.sizes.xs, marginTop: spacing.xs },
  chart: { flexDirection: 'row', marginTop: spacing.sm },
  day: { flex: 1, alignItems: 'center' },
  track: { height: 44, justifyContent: 'flex-end', alignItems: 'center' },
  bar: { width: 14, borderRadius: radius.sm, backgroundColor: colors.secondaryDark },
  zero: { fontSize: typography.sizes.xs, color: colors.textSecondary },
  today: { color: colors.text, fontWeight: '700', textDecorationLine: 'underline' },
  line: { color: colors.textSecondary, fontSize: typography.sizes.sm, marginVertical: spacing.sm },
});
