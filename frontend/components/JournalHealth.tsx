import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useJournalReading } from '../contexts/JournalHealthContext';
import { colors, radius, shadows, spacing, typography } from '../theme/colors';

export function OuraToday({ refresh }: { refresh: number }) {
  const scores = useJournalReading('ouraScores', undefined, refresh).reading?.value;
  if (!scores) return null;
  const items = [
    ['Readiness', scores.readiness],
    ['Sleep', scores.sleep],
    ['Activity', scores.activity],
  ] as const;
  return (
    <View style={[styles.card, shadows.small]}>
      <Text accessibilityRole="header" style={styles.heading}>Oura · Today</Text>
      <View style={styles.scores}>
        {items.map(([label, value]) => value != null && (
          <View key={label} accessible accessibilityLabel={`${label}, ${value} out of 100`}>
            <Text style={styles.caption}>{label}</Text>
            <Text style={styles.score}>{value}<Text style={styles.caption}> / 100</Text></Text>
          </View>
        ))}
      </View>
    </View>
  );
}

export function StepsWeek({ refresh }: { refresh: number }) {
  const days = useJournalReading('steps', undefined, refresh).reading?.value;
  if (!days) return null;
  const total = days.reduce((sum, d) => sum + (d.steps ?? 0), 0);
  const peak = Math.max(1, ...days.map(d => d.steps ?? 0));
  return (
    <View style={[styles.card, shadows.small]}>
      <Text style={styles.heading}>{total.toLocaleString()} steps this week</Text>
      <Text style={styles.caption}>Includes runs and walks. Today is partial.</Text>
      <View style={styles.chart}>
        {days.map(({ date, steps, today }) => (
          <View
            key={date.getTime()}
            style={styles.day}
            accessible
            accessibilityLabel={`${date.toLocaleDateString()}${today ? ', today so far' : ''}, ${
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

export function SleepBeforeRun({ start }: { start: number }) {
  const minutes = useJournalReading('sleep', start).reading?.value;
  if (!minutes) return null;
  return (
    <Text style={styles.line}>
      Sleep before this run: {Math.floor(minutes / 60)} h {minutes % 60} min
    </Text>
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
