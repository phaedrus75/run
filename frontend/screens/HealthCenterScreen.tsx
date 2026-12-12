import React, { useCallback, useState } from 'react';
import { Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { Ionicons } from '@expo/vector-icons';
import DateTimePicker from '@react-native-community/datetimepicker';
import { OuraScores, StepsWeek, sleepDuration } from '../components/JournalHealth';
import { useJournalReading, useJournalSettings } from '../contexts/JournalHealthContext';
import { reviewAnchor, selectedReader, type Metric, type Reading } from '../services/journalHealth';
import { getWatchDiagnostics } from '../services/watchBridge';
import { colors, radius, spacing, typography } from '../theme/colors';

type Icon = keyof typeof Ionicons.glyphMap;
type Navigation = {
  navigate(name: 'HealthConnections' | 'AppleHealthImport'): void;
  navigate(name: 'OuraCenter', params: { day: number }): void;
};

function Link({ icon, title, onPress }: { icon: Icon; title: string; onPress: () => void }) {
  return (
    <Pressable style={styles.row} accessibilityRole="button" onPress={onPress}>
      <Ionicons name={icon} size={21} color={colors.secondaryDark} />
      <Text style={[styles.title, styles.flex]}>{title}</Text>
      <Ionicons name="chevron-forward" size={17} color={colors.textSecondary} />
    </Pressable>
  );
}

function WatchStatus({ refresh, readings }: { refresh: number; readings: string[] }) {
  const active = useJournalSettings()?.active;
  const [watch, setWatch] = useState<Awaited<ReturnType<typeof getWatchDiagnostics>> | null>();
  useFocusEffect(useCallback(() => {
    if (!active) return;
    let current = true;
    getWatchDiagnostics().then(info => { if (current) setWatch(info); })
      .catch(() => { if (current) setWatch(null); });
    return () => { current = false; setWatch(undefined); };
  }, [active, refresh]));
  const status = watch === undefined ? 'Checking pairing…'
    : watch?.isPaired == null || watch.activationError || watch.activationState !== 'activated'
      ? 'Pairing status unavailable'
    : !watch.isPaired ? 'No paired Watch'
    : watch.isWatchAppInstalled === false ? 'Paired · ZenRun app not installed'
    : watch.isWatchAppInstalled ? 'Paired · ZenRun app installed' : 'Paired';
  return (
    <View style={styles.section}>
      <View style={styles.row}>
        <Ionicons name="watch-outline" size={22} color={colors.secondaryDark} />
        <Text accessibilityRole="header" style={styles.title}>Apple Watch</Text>
      </View>
      <Text style={styles.body}>{status}</Text>
      <Text style={styles.note}>
        {readings.length ? `Apple Health lists Watch as a source for ${readings.join(', ')}.`
          : 'Apple Health does not always identify the recording device.'}
        {' '}The ZenRun Watch app sends recorded runs and walks separately.
      </Text>
    </View>
  );
}

function ReadingRow({ icon, title, value, result, source, time = false }: {
  icon: Icon; title: string; value?: string; source?: string; time?: boolean;
  result: { reading?: Reading<Metric> | null; failed?: boolean; loading?: boolean };
}) {
  const reading = result.reading;
  const status = result.failed ? 'Could not refresh' : result.loading ? 'Checking…'
    : reading === undefined ? 'Off' : value ?? 'No reading';
  const origin = source ?? reading?.sources?.join(', ') ?? reading?.source;
  return (
    <View style={styles.row} accessible>
      <Ionicons name={icon} size={21} color={value ? colors.secondaryDark : colors.textSecondary} />
      <View style={styles.flex}>
        <Text style={styles.body}>{title}</Text>
        {value && origin && (
          <Text style={styles.note}>{origin}{time && reading
            ? ` · ${reading.latest.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}` : ''}</Text>
        )}
      </View>
      <Text style={[styles.value, !value && styles.note]}>{status}</Text>
    </View>
  );
}

export function HealthCenterScreen({ navigation }: { navigation: Navigation }) {
  const settings = useJournalSettings();
  const today = settings?.day ?? new Date().setHours(0, 0, 0, 0);
  const [selected, setSelected] = useState<number>();
  const [refresh, setRefresh] = useState(0);
  const day = Math.min(selected ?? today, today);
  const anchor = reviewAnchor(day, today);
  const sleep = useJournalReading('sleep', anchor, refresh);
  const steps = useJournalReading('steps', anchor, refresh);
  const heart = useJournalReading('restingHeartRate', anchor, refresh);
  const hrv = useJournalReading('hrv', anchor, refresh);
  const strength = useJournalReading('strength', anchor, refresh);
  const weight = useJournalReading('weight', anchor, refresh);
  const oura = useJournalReading('ouraScores', anchor, refresh);
  const results = [sleep, steps, heart, hrv, strength, weight, oura];
  const loading = results.some(r => r.loading);
  const minutes = sleep.reading?.value;
  const days = steps.reading?.value;
  const count = days?.find(d => d.today);
  const bpm = heart.reading?.value;
  const variability = hrv.reading?.value;
  const sessions = strength.reading?.value;
  const change = weight.reading?.value;
  const scores = oura.reading?.value;
  const watchReadings = [
    ['sleep', sleep.reading?.sources?.join(', ')], ['steps', count?.source],
    ['resting heart rate', heart.reading?.source], ['heart rate variability', hrv.reading?.source],
  ].filter(([, source]) => source && /\bApple Watch\b/i.test(source)).map(([name]) => name!);
  const connected = settings && selectedReader(settings.readers, settings.choices, 'ouraScores');
  const ouraStatus = !connected ? 'Not connected' : oura.loading ? 'Checking scores…'
    : oura.reason === 'paused' ? 'Connections are paused'
    : oura.reason === 'reconnect' ? 'Sign in again in Health connections'
    : oura.reason === 'permission' ? 'Check your Oura membership and daily permission'
    : oura.reason === 'limited' ? 'Request limit reached. Try again later.'
    : oura.failed ? 'Could not refresh scores'
    : !scores ? 'No scores for this date. Sync your ring in Oura, then pull to refresh.'
    : Object.values(scores).some(n => n == null) ? 'Daily scores · A dash means no score for this date.' : 'Daily scores';
  const manage = () => navigation.navigate('HealthConnections');
  function select(date: Date) {
    const start = date.setHours(0, 0, 0, 0);
    setSelected(start < today ? start : undefined);
  }
  function move(offset: number) {
    const date = new Date(day);
    date.setDate(date.getDate() + offset);
    select(date);
  }

  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content}
      refreshControl={<RefreshControl refreshing={refresh > 0 && loading} onRefresh={() => setRefresh(n => n + 1)} />}>
      <View style={styles.calendar}>
        <Pressable accessibilityLabel="Previous day" accessibilityRole="button" style={styles.arrow} onPress={() => move(-1)}>
          <Ionicons name="chevron-back" size={21} color={colors.text} />
        </Pressable>
        <DateTimePicker mode="date" display="compact" value={new Date(day)} maximumDate={new Date(today)}
          onChange={(_, date) => { if (date) select(date); }} />
        <Pressable accessibilityLabel="Next day" accessibilityRole="button" disabled={day === today}
          style={styles.arrow} onPress={() => move(1)}>
          <Ionicons name="chevron-forward" size={21} color={day === today ? colors.textLight : colors.text} />
        </Pressable>
        <Pressable accessibilityRole="button" style={styles.arrow} disabled={day === today} onPress={() => setSelected(undefined)}>
          <Text style={day === today ? styles.note : styles.body}>Today</Text>
        </Pressable>
      </View>
      <View style={styles.section}>
        <Link icon="options-outline" title="Health connections" onPress={manage} />
        <Text style={styles.note}>Choose what to show. These readings stay on this iPhone and are private to you.</Text>
      </View>
      {settings?.error ? (
        <Pressable accessibilityRole="button" style={styles.section} onPress={settings.reload}>
          <Text style={styles.body}>Could not load your choices. Tap to retry.</Text>
        </Pressable>
      ) : !settings?.ready ? <Text style={styles.body}>Loading your choices…</Text> : (
        <>
          <View style={[styles.section, styles.oura]}>
            <Text accessibilityRole="header" style={styles.title}>Oura</Text>
            <Text style={styles.note}>{ouraStatus}</Text>
            {scores && <OuraScores scores={scores} />}
            <Link icon="stats-chart-outline" title="Oura Center"
              onPress={() => navigation.navigate('OuraCenter', { day })} />
            <Text style={styles.note}>Explore sleep and activity in Oura trends. Open Personal insights to compare recovery with your runs and walks.</Text>
            {(!connected || oura.failed) && <Link icon="link-outline"
              title={connected ? 'Manage Oura' : 'Set up Oura'} onPress={manage} />}
          </View>
          <View style={styles.section}>
            <Text accessibilityRole="header" style={styles.title}>Apple Health</Text>
            <ReadingRow icon="moon-outline" title="Sleep overnight" result={sleep}
              value={minutes != null ? sleepDuration(minutes) : undefined} />
            <ReadingRow icon="heart-outline" title="Resting heart rate" time result={heart}
              value={bpm != null ? `${bpm} bpm` : undefined} />
            <ReadingRow icon="pulse-outline" title="Heart rate variability" time result={hrv}
              value={variability != null ? `${variability} ms` : undefined} />
            <ReadingRow icon="footsteps-outline" title={day === today ? 'Steps so far' : 'Steps'} result={steps}
              source={count?.source} value={count?.steps?.toLocaleString()} />
            {days && <StepsWeek days={days} />}
            <View style={styles.divider} />
            <Text style={styles.note}>Monday through {day === today ? 'today' : 'the selected day'}</Text>
            <ReadingRow icon="barbell-outline" title="Strength sessions" result={strength} value={sessions?.toString()} />
            <ReadingRow icon="scale-outline" title="Weight change" result={weight} value={change != null
              ? `${change > 0 ? '+' : ''}${change.toFixed(1)} lb` : weight.reading ? 'Need two days' : undefined} />
            <Text style={styles.note}>Heart readings show the latest sample that day. If a reading is missing, check the source app and your Apple Health permissions.</Text>
          </View>
        </>
      )}
      <WatchStatus refresh={refresh} readings={watchReadings} />
      <View style={styles.section}>
        <Link icon="download-outline" title="Import runs and walks" onPress={() => navigation.navigate('AppleHealthImport')} />
        <Text style={styles.note}>Select workouts from Apple Health to save to your ZenRun account.</Text>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  content: { padding: spacing.md, gap: spacing.md, paddingBottom: spacing.xl },
  calendar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap' },
  arrow: { minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  section: { backgroundColor: colors.surface, borderRadius: radius.lg, padding: spacing.md, gap: spacing.sm },
  oura: { backgroundColor: '#EFF6F3' },
  title: { color: colors.text, fontWeight: '600', fontSize: typography.sizes.md },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, minHeight: 44 },
  flex: { flex: 1 },
  body: { color: colors.text, fontSize: typography.sizes.sm },
  value: { color: colors.text, fontSize: typography.sizes.md, fontWeight: '600', fontVariant: ['tabular-nums'], maxWidth: '44%' },
  note: { color: colors.textSecondary, fontSize: typography.sizes.sm, lineHeight: 19, fontWeight: '400' },
  divider: { borderBottomWidth: StyleSheet.hairlineWidth, borderColor: colors.border, marginVertical: spacing.sm },
});
