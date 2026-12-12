import React, { useEffect, useState } from 'react';
import { Alert, Pressable, ScrollView, StyleSheet, Switch, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useIsFocused } from '@react-navigation/native';
import { useJournalReading, useJournalSettings } from '../contexts/JournalHealthContext';
import { ouraConfig, OuraError } from '../services/oura';
import type { Metric } from '../services/journalHealth';
import { colors, radius, spacing, typography } from '../theme/colors';

const displays: { metric: Metric; title: string; detail: string }[] = [
  { metric: 'steps', title: 'Steps', detail: 'See daily totals and steps taken before a run or walk.' },
  { metric: 'sleep', title: 'Sleep', detail: 'See sleep duration before each run and walk.' },
  { metric: 'restingHeartRate', title: 'Resting heart rate', detail: 'See the latest resting pulse that day and before each run or walk.' },
  { metric: 'hrv', title: 'Heart rate variability', detail: 'See the latest HRV measurement (SDNN) in milliseconds, including readings from Apple Watch.' },
  { metric: 'strength', title: 'Strength', detail: 'Count strength workouts in your weekly reflection.' },
  { metric: 'weight', title: 'Weight trend', detail: 'Compare two or more days in your weekly reflection.' },
];

function DisplayRow({ metric, title, detail }: typeof displays[number]) {
  const settings = useJournalSettings();
  const [refresh, setRefresh] = useState(0);
  const { reading, loading, failed } = useJournalReading(metric, undefined, refresh);
  const reader = settings?.readers[metric];
  if (!settings || !reader) return null;
  const enabled = settings.choices[metric] === reader.providerId;
  const available = reader.available();
  const status = !available ? 'Unavailable on this device'
    : failed ? 'Could not refresh'
    : loading || settings.pending === metric ? 'Checking…'
    : !enabled ? null
    : reading ? [
        reading.source !== reader.providerName && reading.source,
        reading.latest.toLocaleDateString(),
        reading.value == null && metric === 'weight' && 'A second day is needed for a trend',
      ].filter(Boolean).join(' · ')
    : `No data available ${metric === 'sleep' ? 'for last night'
      : metric === 'restingHeartRate' || metric === 'hrv' ? 'today' : 'this week'}`;
  return (
    <View style={styles.row}>
      <View style={styles.heading}>
        <Text style={styles.title}>{title}</Text>
        <Switch
          accessibilityLabel={title}
          accessibilityHint={detail}
          value={enabled}
          disabled={!settings.ready || !!settings.pending || (!enabled && !available)}
          trackColor={{ true: colors.secondaryDark }}
          onValueChange={value => {
            settings.toggle(metric, value).catch(() =>
              Alert.alert('Could not change this setting', 'Your previous choice is still in effect. Please try again.'),
            );
          }}
        />
      </View>
      <Text style={styles.body}>{detail}</Text>
      <Text style={styles.source}>{[reader.providerName, status].filter(Boolean).join(' · ')}</Text>
      {enabled && available && !loading && !reading && (
        <Pressable accessibilityRole="button" hitSlop={8} onPress={() => setRefresh(n => n + 1)}>
          <Text style={styles.link}>Retry {title.toLowerCase()}</Text>
        </Pressable>
      )}
    </View>
  );
}

function OuraConnection() {
  const settings = useJournalSettings();
  const account = settings?.account;
  const enabled = settings?.choices.ouraScores === 'oura';
  const [refresh, setRefresh] = useState(0);
  const focused = useIsFocused();
  const [availability, setAvailability] = useState<'checking' | 'ready' | 'paused' | 'failed'>('checking');
  const { reading, loading, failed, reason } = useJournalReading('ouraScores', undefined, refresh);

  useEffect(() => {
    if (!account || enabled || !settings?.active || !settings.ready || !focused) return;
    let current = true;
    setAvailability('checking');
    ouraConfig(account).then(() => {
      if (current) setAvailability('ready');
    }).catch(error => {
      if (current) setAvailability(error instanceof OuraError && error.reason === 'paused' ? 'paused' : 'failed');
    });
    return () => { current = false; };
  }, [account, enabled, settings?.active, settings?.ready, focused, refresh]);

  if (!settings) return null;
  const busy = !settings.ready || !!settings.pending;
  const status = settings.pending === 'ouraScores' ? 'Updating connection…'
    : !enabled && availability === 'checking' ? 'Checking Oura availability…'
    : !enabled && availability === 'paused' ? 'Oura connections are paused.'
    : !enabled && availability === 'failed' ? 'Could not check Oura availability.'
    : !enabled ? 'Not connected'
    : loading ? 'Checking today’s scores…'
    : reason === 'paused' ? 'Oura connections are paused.'
    : reason === 'reconnect' ? 'Sign in to Oura again to resume updates.'
    : reason === 'permission' ? 'Check your Oura membership and daily summary permission.'
    : reason === 'limited' ? 'Oura is limiting requests. Try again later.'
    : failed ? 'Could not refresh scores.'
    : reading ? `Connected · Scores for ${reading.latest.toLocaleDateString()}`
    : 'Connected · No scores for today yet. Sync your ring in Oura and retry.';

  async function change(connect: boolean) {
    if (!settings || busy) return;
    try {
      const completed = await settings.toggle('ouraScores', connect);
      if (!connect && !completed) {
        Alert.alert('Disconnected on this iPhone', 'ZenRun could not confirm revocation. Remove ZenRun from your connected apps in Oura.');
      }
    } catch (error) {
      Alert.alert(connect ? 'Could not connect Oura' : 'Could not disconnect Oura',
        error instanceof OuraError && error.reason === 'reconnect'
          ? 'Allow daily summaries when you sign in to Oura.'
          : 'Check your connection and try again.');
    }
  }

  return (
    <View style={styles.card}>
      <View style={styles.row}>
        <Text accessibilityRole="header" style={styles.importTitle}>Oura</Text>
        <Text style={styles.body}>Show daily Readiness, Sleep and Activity scores on Home, in Health Center and alongside runs and walks for that date. Sleep duration, steps and workout imports still come from Apple Health.</Text>
        <Text style={styles.body}>Open Oura Center for detailed readings, personal baselines and optional permissions. Oura trends use only Oura. If you compare runs and walks, ZenRun also checks your journal and any connected Apple Health strength days on this iPhone.</Text>
        <Text style={styles.body}>ZenRun’s server handles sign-in and renewal. This iPhone reads data directly from Oura. Disconnect here at any time or revoke access in Oura. Signing out of ZenRun removes the connection from this iPhone.</Text>
        <Text style={styles.source} accessibilityLiveRegion="polite">{status}</Text>
      </View>
      <View style={styles.actions}>
        {((!enabled && availability === 'ready') || reason === 'reconnect' || reason === 'permission') && (
          <Pressable accessibilityRole="button" disabled={busy} onPress={() => void change(true)}>
            <Text style={styles.link}>{enabled ? 'Reconnect Oura' : 'Connect Oura'}</Text>
          </Pressable>
        )}
        {((!enabled && (availability === 'paused' || availability === 'failed')) ||
          (enabled && !loading && !reading && reason !== 'reconnect')) && (
          <Pressable accessibilityRole="button" disabled={busy} onPress={() => setRefresh(n => n + 1)}>
            <Text style={styles.link}>Retry</Text>
          </Pressable>
        )}
        {enabled && (
          <Pressable accessibilityRole="button" disabled={busy} onPress={() => Alert.alert(
            'Disconnect Oura?', 'Remove Oura readings from ZenRun and stop updates. Apple Health won’t change.',
            [{ text: 'Cancel', style: 'cancel' },
             { text: 'Disconnect', style: 'destructive', onPress: () => void change(false) }],
          )}>
            <Text style={styles.link}>Disconnect Oura</Text>
          </Pressable>
        )}
      </View>
    </View>
  );
}

export function HealthConnectionsScreen({ navigation }: { navigation: { navigate: (name: string) => void } }) {
  const settings = useJournalSettings();
  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
      <Text style={styles.intro}>
        Choose what appears in your journal. These summaries stay on this iPhone. ZenRun does not send them to the Guide or share them with other runners.
      </Text>
      {!settings?.error && <OuraConnection />}
      {settings?.error ? (
        <Pressable style={styles.card} accessibilityRole="button" onPress={settings.reload}>
          <Text style={styles.body}>Could not load your choices. No summaries are active.</Text>
          <Text style={styles.link}>Try again</Text>
        </Pressable>
      ) : (
        <View style={styles.card}>
          <Text accessibilityRole="header" style={styles.importTitle}>Apple Health</Text>
          {displays.map(item => <DisplayRow key={item.metric} {...item} />)}
        </View>
      )}
      <Text style={styles.body}>
        Apple Health can include data from your Watch, Oura and other apps. Missing data? In Health, tap your profile, then Apps and ZenRun to review access. Turning off a display here leaves those permissions unchanged.
      </Text>
      <Pressable
        style={[styles.card, styles.heading]}
        accessibilityRole="button"
        onPress={() => navigation.navigate('AppleHealthImport')}
      >
        <View style={styles.copy}>
          <Text style={styles.importTitle}>Import runs and walks</Text>
          <Text style={styles.body}>Separately, choose workouts to save to your ZenRun account.</Text>
        </View>
        <Ionicons name="chevron-forward" color={colors.textSecondary} size={20} />
      </Pressable>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  content: { padding: spacing.md, gap: spacing.md, paddingBottom: spacing.xl },
  intro: { fontSize: typography.sizes.md, color: colors.text },
  card: { backgroundColor: colors.surface, borderRadius: radius.lg, padding: spacing.md, gap: spacing.lg },
  row: { gap: spacing.xs },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.lg },
  heading: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  copy: { flex: 1, gap: spacing.xs },
  importTitle: { color: colors.text, fontSize: typography.sizes.md, fontWeight: '600' },
  title: { flex: 1, color: colors.text, fontSize: typography.sizes.md, fontWeight: '600' },
  body: { color: colors.textSecondary, fontSize: typography.sizes.sm },
  source: { color: colors.textSecondary, fontSize: typography.sizes.xs },
  link: { color: colors.text, textDecorationLine: 'underline', paddingVertical: spacing.sm },
});
