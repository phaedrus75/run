import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, FlatList, Pressable, StyleSheet, Text, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useAuth } from '../contexts/AuthContext';
import {
  exerciseApi, gymApi, stepsApi, weightApi,
  type GymWorkout, type StepEntry, type WeightEntry,
} from '../services/api';
import { colors, radius, shadows, spacing, typography } from '../theme/colors';

const sections = ['Gym', 'Steps', 'Weight'] as const;
type Section = typeof sections[number];
type Entry = GymWorkout | StepEntry | WeightEntry;
const emptyMessages = {
  Gym: 'No saved gym sessions.',
  Steps: 'No saved step entries.',
  Weight: 'No saved weights.',
};
const PAGE_SIZE = 50;
const LEGACY_SYNC_PREF = '@zenrun/apple_health_weight_auto_sync_pref';

interface Props {
  navigation: {
    navigate(name: 'HealthConnections'): void;
  };
  route: { name: string };
}

function initialSection(name: string): Section {
  if (name === 'WeightTab') return 'Weight';
  if (name === 'StepsTab' || name === 'StepsHistory') return 'Steps';
  return 'Gym';
}

export function PastRecordsScreen({ navigation, route }: Props) {
  const { user } = useAuth();
  if (!user) return null;
  return (
    <PastRecords
      key={`${user.id}:${route.name}`}
      userId={user.id}
      navigation={navigation}
      initial={initialSection(route.name)}
    />
  );
}

function PastRecords({ userId, navigation, initial }: {
  userId: number;
  navigation: Props['navigation'];
  initial: Section;
}) {
  const [section, setSection] = useState(initial);
  const [showNotice, setShowNotice] = useState(false);
  const seenKey = `@zenrun/journal_v17/weight_notice_seen/${userId}`;

  // The old sync preference belongs to WeightTab. Only mark this notice as seen.
  useFocusEffect(useCallback(() => {
    let active = true;
    Promise.all([AsyncStorage.getItem(LEGACY_SYNC_PREF), AsyncStorage.getItem(seenKey)])
      .then(([pref, seen]) => {
        if (active && pref === 'enabled' && !seen) setShowNotice(true);
      })
      .catch(() => {});
    return () => {
      active = false;
      setShowNotice(false);
    };
  }, [seenKey]));

  useEffect(() => {
    if (showNotice) void AsyncStorage.setItem(seenKey, '1').catch(() => {});
  }, [showNotice, seenKey]);

  const notice = showNotice ? (
    <View style={styles.card}>
      <Text style={styles.body}>
        Your earlier weights are saved. To see this week’s change, turn on Weight trend in Health connections.
      </Text>
      <View style={styles.row}>
        <Pressable
          accessibilityRole="button"
          style={styles.action}
          onPress={() => navigation.navigate('HealthConnections')}
        >
          <Text style={styles.actionText}>Health connections</Text>
        </Pressable>
        <Pressable accessibilityRole="button" style={styles.action} onPress={() => setShowNotice(false)}>
          <Text style={styles.actionText}>Dismiss</Text>
        </Pressable>
      </View>
    </View>
  ) : null;

  return (
    <View style={styles.container}>
      <View style={[styles.row, styles.tabs]}>
        {sections.map(name => (
          <Pressable
            key={name}
            accessibilityRole="tab"
            accessibilityState={{ selected: section === name }}
            style={[styles.action, styles.tab, section === name && styles.selected]}
            onPress={() => setSection(name)}
          >
            <Text style={[styles.heading, section === name && styles.selectedText]}>{name}</Text>
          </Pressable>
        ))}
      </View>
      <RecordList key={section} section={section} notice={notice} />
    </View>
  );
}

function RecordList({ section, notice }: { section: Section; notice: React.ReactElement | null }) {
  const [entries, setEntries] = useState<Entry[]>([]);
  const [limit, setLimit] = useState(PAGE_SIZE);
  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [hasMore, setHasMore] = useState(false);
  const [timed, setTimed] = useState<Set<string> | null>(null);

  // Workout logs store both seconds and repetitions in `reps`. The catalogue
  // identifies timed exercises, but a failed lookup must not hide the history.
  useEffect(() => {
    if (section !== 'Gym') return;
    let active = true;
    exerciseApi.getAll().then(catalogue => {
      if (active) setTimed(new Set(catalogue.filter(ex => ex.is_timed).map(ex => ex.name)));
    }).catch(() => {});
    return () => { active = false; };
  }, [section]);

  useFocusEffect(useCallback(() => {
    let active = true;
    setStatus('loading');
    // All three endpoints order newest first. Steps and weights only accept
    // a limit, so request a larger window plus one row to detect older records.
    const api = section === 'Gym' ? gymApi : section === 'Steps' ? stepsApi : weightApi;
    api.getAll(limit + 1).then(rows => {
      if (!active) return;
      setEntries(rows.slice(0, limit));
      setHasMore(rows.length > limit);
      setStatus('ready');
    }).catch(() => {
      if (active) setStatus('error');
    });
    return () => { active = false; };
  }, [section, limit, attempt]));

  return (
    <FlatList
      data={entries}
      contentContainerStyle={styles.content}
      keyExtractor={item => String(item.id)}
      renderItem={({ item }) => <RecordCard entry={item} timed={timed} />}
      ListHeaderComponent={notice}
      ListEmptyComponent={status === 'ready' ? <Text style={styles.message}>{emptyMessages[section]}</Text> : null}
      ListFooterComponent={
        status === 'loading' ? (
          <ActivityIndicator accessibilityLabel="Loading records" color={colors.primary} />
        ) : status === 'error' ? (
          <View>
            <Text style={styles.message}>Couldn’t load records.</Text>
            <Pressable accessibilityRole="button" style={styles.action} onPress={() => setAttempt(n => n + 1)}>
              <Text style={styles.actionText}>Retry</Text>
            </Pressable>
          </View>
        ) : hasMore ? (
          <Pressable accessibilityRole="button" style={styles.action} onPress={() => setLimit(n => n + PAGE_SIZE)}>
            <Text style={styles.actionText}>Show older records</Text>
          </Pressable>
        ) : null
      }
    />
  );
}

function recordDate(entry: Entry) {
  // Step days are calendar dates. Avoid shifting them across midnight.
  const value = 'recorded_date' in entry ? `${entry.recorded_date.slice(0, 10)}T12:00:00`
    : 'recorded_at' in entry ? entry.recorded_at : entry.completed_at;
  const date = value ? new Date(value) : null;
  if (!date || Number.isNaN(date.getTime())) return 'Date unavailable';
  return date.toLocaleDateString(undefined, {
    weekday: 'short', day: 'numeric', month: 'short', year: 'numeric',
  });
}

function RecordCard({ entry, timed }: { entry: Entry; timed: Set<string> | null }) {
  const source = 'source' in entry ? entry.source : undefined;
  return (
    <View style={styles.card}>
      <Text style={styles.heading} accessibilityRole="header">{recordDate(entry)}</Text>
      {'step_count' in entry && <Text style={styles.body}>{entry.step_count.toLocaleString()} steps</Text>}
      {'weight_lbs' in entry && <Text style={styles.body}>{entry.weight_lbs} lb</Text>}
      {'exercises' in entry && (
        <>
          {entry.duration_minutes != null && <Text style={styles.body}>{entry.duration_minutes} min</Text>}
          {entry.exercises.map((exercise, index) => {
            const isTimed = timed?.has(exercise.name);
            const unit = isTimed ? ' s' : timed || exercise.weight_kg > 0 ? ' reps' : '';
            const sets = (exercise.sets ?? []).map(set =>
              `${set.reps}${unit}${set.completed ? '' : ' (incomplete)'}`,
            );
            return (
              <View key={index}>
                <Text style={styles.body}>
                  {exercise.name}{!isTimed || exercise.weight_kg > 0 ? ` · ${exercise.weight_kg} kg` : ''}
                </Text>
                <Text style={styles.detail}>{sets.length ? `Sets: ${sets.join(' · ')}` : 'No sets recorded'}</Text>
              </View>
            );
          })}
        </>
      )}
      {entry.notes ? <Text style={styles.body}>{entry.notes}</Text> : null}
      {source ? (
        <Text style={styles.detail}>
          Source: {source === 'apple_health' ? 'Apple Health' : source === 'manual' ? 'Manual' : source}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  tabs: { marginHorizontal: spacing.lg, marginTop: spacing.md },
  tab: { flexGrow: 1, backgroundColor: colors.surface, borderRadius: radius.full, paddingHorizontal: spacing.md },
  selected: { backgroundColor: colors.text },
  selectedText: { color: colors.textOnPrimary },
  content: { padding: spacing.lg, paddingBottom: spacing.xxl },
  card: {
    backgroundColor: colors.surface, borderRadius: radius.lg, padding: spacing.md,
    gap: spacing.sm, marginBottom: spacing.md, ...shadows.small,
  },
  heading: { color: colors.text, fontSize: typography.sizes.md, fontWeight: typography.weights.semibold },
  body: { color: colors.text, fontSize: typography.sizes.md },
  detail: { color: colors.textSecondary, fontSize: typography.sizes.sm },
  message: { color: colors.textSecondary, fontSize: typography.sizes.md, textAlign: 'center', marginTop: spacing.lg },
  action: { minHeight: 44, justifyContent: 'center', alignItems: 'center', paddingVertical: spacing.sm },
  actionText: { color: colors.text, fontSize: typography.sizes.md, textDecorationLine: 'underline' },
});
