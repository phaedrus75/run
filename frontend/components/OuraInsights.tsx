import React, { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { useJournalSettings } from '../contexts/JournalHealthContext';
import { selectedReader } from '../services/journalHealth';
import { displayMetric, metrics, type Report } from '../services/ouraAnalysis';
import { activityPatterns, baselines, journalHistory, type Horizon } from '../services/ouraInsights';
import { colors, radius, spacing, typography } from '../theme/colors';

type Props = { report: Report; end: string; horizon: Horizon };
const headings: Partial<Record<ReturnType<typeof baselines>[number]['key'], string>> = {
  readiness: 'Recovery', duration: 'Sleep consistency', vo2: 'Cardiovascular fitness', high: 'Activity and strain',
};
const dateLabel = (day: string) => new Date(`${day}T12:00:00`).toLocaleDateString(undefined,
  { year: 'numeric', month: 'short', day: 'numeric' });

function BaselineCard({ report, end, horizon }: Props) {
  const rows = useMemo(() => baselines(report, end, horizon), [report, end, horizon]);
  return (
    <View style={styles.card}>
      <Text style={styles.title}>Your Oura baseline</Text>
      <Text style={styles.note}>Recent averages against the preceding {horizon} days. Counts show days with readings.</Text>
      {rows.map(({ key, recent, usual, change, recentDays }, i) => {
        const format = (n: number | null) => key === 'bedtime' ? n == null ? '—' : `${Math.round(n)} min` : displayMetric(key, n);
        const title = headings[key];
        const off = recentDays === 30 && !report.scopes.includes('heart_health');
        if (off && !title) return null;
        const flat = change != null && format(Math.abs(change)) === format(0);
        return (
          <View key={key} style={styles.block}>
            {title && <Text style={[styles.sub, i > 0 && styles.space]}>{title} · {recentDays} days</Text>}
            {off ? <Text style={styles.note}>Turn on cardiovascular data in Data access.</Text> : <>
              <View style={styles.row}>
                <Text style={styles.label}>{key === 'bedtime' ? 'Night-to-night bedtime shift' : metrics[key][0]}</Text>
                <Text style={styles.stat}>{change == null ? '—' : flat ? 'Steady' : `${change > 0 ? '+' : '−'}${format(Math.abs(change))}`}</Text>
              </View>
              <Text style={styles.note}>{format(recent.mean)} ({recent.count}) vs {format(usual.mean)} ({usual.count})</Text>
            </>}
          </View>
        );
      })}
      <Text style={styles.note}>A smaller bedtime shift means more consistent sleep timing. High stress is Oura’s daily total. Changes need readings on at least half the days in both periods. For cardiovascular fitness we require two days in each period.</Text>
    </View>
  );
}

function Comparison({ result, label, group, other, format, observation }: {
  result: ReturnType<typeof activityPatterns>['evening']; label: string; group: string; other: string;
  format: (n: number) => string;
  observation: (difference: number) => string;
}) {
  return (
    <View style={styles.block}>
      <Text style={styles.sub}>{label}</Text>
      {!result ? <Text style={styles.note}>Activity history unavailable. Pull down to retry.</Text>
        : result.difference == null ? (
          <Text style={styles.note}>{group}: {result.group.count} · {other}: {result.other.count}. Need at least five in each group.</Text>
        ) : (
          <>
            <Text style={styles.label}>{format(Math.abs(result.difference)) === format(0)
              ? 'The averages were about the same.' : observation(result.difference)}</Text>
            {([[group, result.group], [other, result.other]] as const).map(([name, stats]) => (
              <View key={name} style={styles.row}>
                <Text style={styles.label}>{name} ({stats.count})</Text>
                <Text style={styles.stat}>{format(stats.mean!)}</Text>
              </View>
            ))}
          </>
        )}
    </View>
  );
}

function pace(seconds: number) {
  const rounded = Math.round(seconds);
  return `${Math.floor(rounded / 60)}:${String(rounded % 60).padStart(2, '0')} /km`;
}

function ActivityCard({ report, end, horizon }: Props) {
  const settings = useJournalSettings();
  const strength = settings && settings.pending !== 'strength'
    ? selectedReader(settings.readers, settings.choices, 'strength') : undefined;
  const [history, setHistory] = useState<Awaited<ReturnType<typeof journalHistory>>>();
  useEffect(() => {
    const controller = new AbortController();
    setHistory(undefined);
    journalHistory(end, strength, controller.signal).then(rows => {
      if (!controller.signal.aborted) setHistory(rows);
    });
    return () => controller.abort();
  }, [end, strength]);
  const results = useMemo(() => history && activityPatterns(report, history, end, horizon), [history, report, end, horizon]);
  if (!results) return <ActivityIndicator accessibilityLabel="Matching journal activities" color={colors.secondaryDark} />;
  return (
    <View style={styles.card}>
      <Text style={styles.title}>Runs and walks · {horizon} days</Text>
      <Text style={styles.note}>Averages from your ZenRun journal and Oura. These comparisons can’t establish cause. Unlogged activities can affect both groups.</Text>
      <Comparison result={results.evening} label="Time asleep after a run starting at 6 pm or later"
        group="Evening run" other="No evening run logged" format={n => displayMetric('duration', n)}
        observation={d => `You slept ${displayMetric('duration', Math.abs(d))} ${d > 0 ? 'longer' : 'less'} on average after evening runs.`} />
      <Comparison result={results.longWalk} label="Overnight HRV after a walk of at least an hour"
        group="Long walk" other="No long walk logged" format={n => displayMetric('hrv', n)}
        observation={d => `HRV averaged ${displayMetric('hrv', Math.abs(d))} ${d > 0 ? 'higher' : 'lower'} after long walks.`} />
      <Text style={styles.note}>For pace and effort, we use the longest run of at least 1 km each day.</Text>
      <Comparison result={results.nextPace} label="Running pace the day after strength training"
        group="After strength" other="No strength logged" format={pace}
        observation={d => `You averaged ${Math.round(Math.abs(d))} seconds per km ${d > 0 ? 'slower' : 'faster'} after strength days.`} />
      <Text style={styles.note}>Strength days: ZenRun gym{strength ? ', Apple Health' : ''}{report.scopes.includes('workout') ? ', Oura workouts' : ''}. We count each day once. Distance and terrain can also change pace.</Text>
      <Comparison result={results.tough} label="Runs you rated Tough by overnight low heart rate"
        group="Above usual" other="At or below usual" format={n => `${Math.round(n)}%`}
        observation={d => `You rated runs Tough ${d > 0 ? 'more' : 'less'} often when your overnight low was above usual.`} />
      <Text style={styles.note}>We use Oura’s overnight low to estimate resting heart rate. Your usual low averages at least 15 of the preceding 30 nights. Only rated runs count.</Text>
      <Text style={styles.title}>Before your fastest runs</Text>
      {!history?.runs ? <Text style={styles.note}>Run history unavailable.</Text>
        : !results.km ? <Text style={styles.note}>No runs matched to a completed night of sleep.</Text> : (
          <>
            <Text style={styles.note}>Your most frequent distance with overnight data, rounded to the nearest 0.5 km: {results.km} km. We compare the fastest third by pace, including ties, with the rest.</Text>
            {results.recovery.map(r => (
              <Comparison key={r.key} label={metrics[r.key][0]} result={r} group="Fastest" other="Other runs"
                format={n => displayMetric(r.key, n)}
                observation={d => r.key === 'duration'
                  ? `You slept ${displayMetric('duration', Math.abs(d))} ${d > 0 ? 'longer' : 'less'} before your fastest runs.`
                  : `${metrics[r.key][0]} averaged ${displayMetric(r.key, Math.abs(d))} ${d > 0 ? 'higher' : 'lower'} before your fastest runs.`} />
            ))}
          </>
        )}
    </View>
  );
}

export function OuraInsights({ report, end }: { report?: Report; end: string }) {
  const [horizon, setHorizon] = useState<Horizon>(90);
  const [journal, setJournal] = useState(false);
  if (!report) return null;
  return (
    <>
      <Text style={styles.note}>Through {dateLabel(end)} · Completed days only</Text>
      <View style={styles.row}>
        {([30, 90, 180] as const).map(n => (
          <Pressable key={n} accessibilityRole="button" accessibilityState={{ selected: horizon === n }}
            style={[styles.choice, n === horizon && styles.active]} onPress={() => setHorizon(n)}>
            <Text style={n === horizon ? styles.on : styles.stat}>{n} days</Text>
          </Pressable>
        ))}
      </View>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded: journal }} style={styles.button}
        onPress={() => setJournal(!journal)}>
        <Text style={styles.stat}>{journal ? 'Hide runs and walks' : 'Compare with runs and walks'}</Text>
      </Pressable>
      {journal ? <ActivityCard report={report} end={end} horizon={horizon} />
        : <Text style={styles.note}>Match Oura nights to your ZenRun journal and connected strength records on this iPhone.</Text>}
      <BaselineCard report={report} end={end} horizon={horizon} />
    </>
  );
}

const teal = '#285E58';
const styles = StyleSheet.create({
  card: { padding: spacing.md, gap: 14, borderRadius: radius.lg, backgroundColor: colors.surface },
  title: { color: colors.text, fontSize: typography.sizes.md, fontWeight: '600' },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  block: { gap: 5 },
  sub: { fontSize: typography.sizes.sm, color: teal, fontWeight: '600', lineHeight: 20 },
  space: { marginTop: 8 },
  stat: { color: teal, fontSize: typography.sizes.sm, fontWeight: '600', fontVariant: ['tabular-nums'] },
  label: { flex: 1, color: colors.text, fontSize: typography.sizes.sm },
  note: { color: colors.textSecondary, fontSize: 13, lineHeight: 19 },
  choice: { flex: 1, alignItems: 'center', paddingVertical: 13, backgroundColor: colors.surface, borderRadius: radius.full },
  active: { backgroundColor: teal },
  on: { color: colors.surface, fontWeight: '600', fontSize: typography.sizes.sm },
  button: { borderRadius: radius.md, padding: 13, alignItems: 'center', borderColor: colors.secondary, borderWidth: 1 },
});
