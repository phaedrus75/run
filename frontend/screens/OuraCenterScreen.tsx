import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, RefreshControl, ScrollView, StyleSheet, Switch, Text, View } from 'react-native';
import DateTimePicker from '@react-native-community/datetimepicker';
import { useIsFocused } from '@react-navigation/native';
import { Ionicons } from '@expo/vector-icons';
import { OuraDetails, OuraSamples } from '../components/OuraDetails';
import { OuraInsights } from '../components/OuraInsights';
import { OuraPatterns, OuraTrends } from '../components/OuraTrends';
import { useJournalSettings } from '../contexts/JournalHealthContext';
import { OuraError, type OuraReader, type Period, type ReportPeriod } from '../services/oura';
import {
  collectionKeys, collections, dayString, dayValue, displayMetric, extraScopes, metrics, shiftDay,
  type MetricKey, type OuraScope, type Report,
} from '../services/ouraAnalysis';
import { colors, radius, spacing, typography } from '../theme/colors';

type Props = {
  route: { params?: { day?: number } };
  navigation: { navigate: (screen: 'HealthConnections') => void };
};

const groups: Record<string, MetricKey[]> = {
  Scores: ['readiness', 'sleep', 'activity'],
  Sleep: ['duration', 'deep', 'rem', 'light', 'awake', 'efficiency', 'latency'],
  Recovery: ['hrv', 'pulse', 'low', 'breath', 'temp', 'tempTrend', 'stress', 'recovery'],
  Activity: ['steps', 'active', 'total', 'high', 'medium', 'easy', 'sitting', 'off', 'resting', 'equivalent'],
  Heart: ['oxygen', 'breathing', 'age', 'wave', 'vo2'],
};

function useReport(reader: OuraReader | undefined, day: string, period: ReportPeriod, refresh: number) {
  const [state, setState] = useState<{ key: string; report?: Report; error?: string }>();
  const key = `${day}:${period}:${refresh}`;
  useEffect(() => {
    if (!reader) return;
    const controller = new AbortController();
    reader.report(day, period, controller.signal).then(report => {
      if (!controller.signal.aborted) setState({ key, report: report ?? undefined, error: report ? undefined : 'retry' });
    }).catch(error => {
      if (!controller.signal.aborted) setState({ key, error: error instanceof OuraError ? error.reason : 'retry' });
    });
    return () => { controller.abort(); setState(undefined); };
  }, [reader, key, day, period]);
  return reader && state?.key === key ? state : undefined;
}

function Action({ label, onPress, disabled = false }: { label: string; onPress: () => void; disabled?: boolean }) {
  return (
    <Pressable accessibilityRole="button" onPress={onPress} disabled={disabled}
      style={[styles.button, disabled && { opacity: 0.5 }]}>
      <Text style={styles.buttonText}>{label}</Text>
    </Pressable>
  );
}

function Coverage({ report }: { report: Report }) {
  const [open, setOpen] = useState(false);
  return (
    <View style={styles.card}>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} style={styles.row} onPress={() => setOpen(!open)}>
        <Text style={[styles.heading, styles.flex]}>Data coverage</Text>
        <Ionicons name={open ? 'chevron-up' : 'chevron-down'} size={18} color={colors.text} />
      </Pressable>
      {open && <>
        <Text style={styles.note}>Records Oura returned for this period and its comparison period. Some features depend on your ring, membership or Oura permissions.</Text>
        {collectionKeys.filter(k => k !== 'heartrate' && k !== 'ring_battery_level').map(k => {
          const [scope, label] = collections[k];
          const issue = report.issues[k];
          return (
            <View key={k} style={styles.row}>
              <Text style={[styles.body, styles.flex]}>{label}</Text>
              <Text style={styles.note}>{!report.scopes.includes(scope) ? 'Off' : issue === 'permission' ? 'Access denied'
                : issue === 'limited' ? 'Rate limited' : issue ? 'Could not load' : report.rows[k]?.length || 'No data'}</Text>
            </View>
          );
        })}
        {report.rows.ring_configuration?.map((ring, i) => (
          <Text key={i} style={styles.note}>{[ring.hardware_type, ring.design, ring.color,
            ring.size && `Size ${ring.size}`, ring.firmware_version && `Firmware ${ring.firmware_version}`]
            .filter(Boolean).join(' · ')}</Text>
        ))}
      </>}
    </View>
  );
}

export function OuraCenterScreen({ route, navigation }: Props) {
  const settings = useJournalSettings();
  const focused = useIsFocused();
  const today = dayString(new Date(settings?.day ?? Date.now()));
  const initial = dayString(new Date(route.params?.day ?? Date.now()));
  const [end, setEnd] = useState(initial > today ? today : initial);
  const [day, setDay] = useState(end);
  const [period, setPeriod] = useState<Period>(30);
  const [insights, setInsights] = useState(false);
  const scroll = useRef<ScrollView>(null);
  const [group, setGroup] = useState('Scores');
  const [metric, setMetric] = useState<MetricKey>('readiness');
  const [refresh, setRefresh] = useState(0);
  const [expanded, setExpanded] = useState(false);
  const [selected, setSelected] = useState<OuraScope[]>();
  const [authorizing, setAuthorizing] = useState(false);
  const [notice, setNotice] = useState('');
  const connected = settings?.choices.ouraScores === 'oura';
  const reader = connected && settings?.ready && settings.active && focused && !authorizing &&
    settings.pending !== 'ouraScores' ? settings.readers.ouraScores : undefined;
  const through = day === today ? shiftDay(day, -1) : day;
  const state = useReport(reader, insights ? through : end, insights ? 'history' : period, refresh);
  const report = state?.report;
  const samples = useReport(!insights && expanded && report ? reader : undefined, day, 'samples', refresh);
  const manage = () => navigation.navigate('HealthConnections');
  const start = shiftDay(end, 1 - period);

  function pickDay(next: string) {
    if (next > today) return;
    if (next < start || next > end) setEnd(next);
    setDay(next);
  }

  async function authorize() {
    if (!reader || !selected || authorizing) return;
    setAuthorizing(true);
    try {
      const accepted = await reader.authorize(selected);
      setNotice(accepted ? 'Oura access updated. Check Data coverage for available records.' : 'Authorization cancelled.');
      if (accepted) setSelected(undefined);
    } catch {
      setNotice('Could not update Oura access. Allow daily summaries and try again with fewer optional data types.');
    } finally {
      setAuthorizing(false);
    }
  }

  if (!settings?.ready || !connected) {
    return (
      <View style={styles.content}>
        <Text style={styles.heading}>Explore your Oura history</Text>
        <Text style={styles.body}>Connect Oura to review sleep, recovery and activity independently of Apple Health. You can choose additional data types later.</Text>
        <Action label="Health connections" onPress={manage} />
      </View>
    );
  }
  const limited = report && Object.values(report.issues).includes('limited');
  return (
    <ScrollView ref={scroll} style={styles.screen} contentContainerStyle={styles.content}
      refreshControl={<RefreshControl refreshing={!!reader && !state && refresh > 0} onRefresh={() => setRefresh(n => n + 1)} />}>
      <View style={styles.row}>
        <Text style={[styles.note, styles.flex]}>Analysis stays on this iPhone</Text>
        <Pressable accessibilityRole="button" disabled={authorizing || !report} hitSlop={10}
          onPress={() => { setNotice(''); setSelected(selected ? undefined : report?.scopes); }}>
          <Text style={styles.link}>{selected ? 'Close' : 'Data access'}</Text>
        </Pressable>
      </View>
      {selected && (
        <View style={styles.card}>
          <Text style={styles.heading}>Choose additional data</Text>
          <Text style={styles.note}>Daily summaries stay on. Select what you want to read, then approve in Oura. Oura may offer fewer permissions. Changes replace your previous choices.</Text>
          {extraScopes.map(([key, label]) => (
            <View key={key} style={styles.row}>
              <Text style={[styles.body, styles.flex]}>{label}</Text>
              <Switch accessibilityLabel={label} value={selected.includes(key)} disabled={authorizing}
                trackColor={{ true: colors.secondaryDark }}
                onValueChange={on => setSelected(on ? [...selected, key] : selected.filter(s => s !== key))} />
            </View>
          ))}
          <Action label={authorizing ? 'Connecting…' : 'Review access in Oura'} disabled={!reader} onPress={() => void authorize()} />
          <Action label="Manage connection" onPress={manage} disabled={authorizing} />
        </View>
      )}
      {!!notice && <Text accessibilityLiveRegion="polite" style={styles.body}>{notice}</Text>}
      <View style={styles.row}>
        {['Oura trends', 'Personal insights'].map((label, index) => {
          const active = insights === (index === 1);
          return (
            <Pressable key={label} style={[styles.chip, styles.flex, active && styles.active]}
              accessibilityRole="button" accessibilityState={{ selected: active }}
              onPress={() => setInsights(index === 1)}>
              <Text style={active ? styles.on : styles.body}>{label}</Text>
            </Pressable>
          );
        })}
      </View>
      <View style={styles.row}>
        <Pressable style={styles.arrow} accessibilityRole="button" accessibilityLabel="Previous day" onPress={() => pickDay(shiftDay(day, -1))}>
          <Ionicons name="chevron-back" size={21} color={colors.text} />
        </Pressable>
        <DateTimePicker mode="date" display="compact" value={new Date(`${day}T00:00:00`)} maximumDate={new Date()}
          onChange={(_, date) => { if (date) pickDay(dayString(date)); }} />
        <Pressable style={styles.arrow} disabled={day >= today} accessibilityRole="button" accessibilityLabel="Next day"
          onPress={() => pickDay(shiftDay(day, 1))}>
          <Ionicons name="chevron-forward" size={21} color={day >= today ? colors.textLight : colors.text} />
        </Pressable>
        <Pressable accessibilityRole="button" style={styles.arrow} onPress={() => pickDay(today)}>
          <Text style={styles.link}>Today</Text>
        </Pressable>
      </View>
      {!insights && <View style={styles.row}>
        {([7, 30, 90] as const).map(length => (
          <Pressable key={length} style={[styles.chip, styles.flex, period === length && styles.active]}
            accessibilityRole="button" accessibilityState={{ selected: period === length }}
            onPress={() => { setPeriod(length); setEnd(day); }}>
            <Text style={period === length ? styles.on : styles.body}>{length} days</Text>
          </Pressable>
        ))}
      </View>}
      {!state && !authorizing && <ActivityIndicator accessibilityLabel="Reading Oura" color={colors.secondaryDark} />}
      {!!state?.error && (
        <View style={styles.card}>
          <Text style={styles.body}>{state.error === 'reconnect' ? 'Reconnect Oura to resume updates.'
            : state.error === 'paused' ? 'Oura connections are paused.' : 'Could not refresh Oura. Please try again.'}</Text>
          <Action label="Health connections" onPress={manage} />
        </View>
      )}
      {report && !!Object.keys(report.issues).length && (
        <Text style={styles.note}>{limited ? 'Oura is limiting requests. Try again later.' : 'Some Oura data is unavailable.'}
          {' '}{insights ? collectionKeys.filter(k => report.issues[k]).map(k => collections[k][1]).join(', ') : 'See Data coverage below.'}</Text>
      )}
      {insights && <OuraInsights report={report} end={through} />}
      {report && !insights && (
        <>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.tabs}>
            {Object.entries(groups).map(([name, keys]) => (
              <Pressable key={name} style={[styles.chip, group === name && styles.active]}
                accessibilityRole="button" accessibilityState={{ selected: group === name }}
                onPress={() => { setGroup(name); setMetric(keys[0]); }}>
                <Text style={group === name ? styles.on : styles.body}>{name}</Text>
              </Pressable>
            ))}
          </ScrollView>
          <OuraTrends report={report} end={end} day={day} period={period} metric={metric} select={pickDay} />
          {end === today && <Text style={styles.note}>Today is still in progress. Averages skip missing days.</Text>}
          <View style={styles.grid}>
            {groups[group].map(key => {
              const [label, source] = metrics[key];
              const allowed = report.scopes.includes(collections[source][0]);
              return (
                <Pressable key={key} accessibilityRole="button" accessibilityState={{ selected: metric === key }}
                  style={[styles.tile, metric === key && styles.selected]}
                  onPress={() => {
                    if (allowed) setMetric(key);
                    else { setSelected(report.scopes); scroll.current?.scrollTo({ y: 0 }); }
                  }}>
                  <Text style={styles.note}>{label}</Text>
                  <Text style={allowed ? styles.heading : styles.link}>{allowed
                    ? displayMetric(key, dayValue(report, key, day)) : 'Off'}</Text>
                </Pressable>
              );
            })}
          </View>
          <Text style={styles.note}>Tap a reading to chart it. A dash means no reading. Use Data access for extra metrics.</Text>
          {period > 7 && <OuraPatterns report={report} end={end} period={period} />}
          <Text style={styles.heading}>{new Date(`${day}T12:00:00`).toLocaleDateString(undefined,
            { weekday: 'long', month: 'short', day: 'numeric' })}</Text>
          <Action label={expanded ? 'Hide detailed readings' : 'View movement, intensity, sessions and pulse'}
            onPress={() => setExpanded(!expanded)} />
          {expanded && !samples && <ActivityIndicator color={colors.secondaryDark} />}
          {expanded && !report.scopes.includes('heartrate') && <Text style={styles.note}>Turn on heart rate in Data access for hourly readings.</Text>}
          {expanded && samples?.error && <Text style={styles.note}>Could not load detailed readings.</Text>}
          {expanded && samples?.report && <OuraSamples key={day} report={samples.report} />}
          <OuraDetails report={report} day={day} />
          <Coverage report={report} />
          <Action label="Manage Oura connection" onPress={manage} />
        </>
      )}
    </ScrollView>
  );
}

const teal = '#285E58';
const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  content: { padding: spacing.md, paddingBottom: spacing.xl, gap: 12 },
  card: { backgroundColor: colors.surface, padding: spacing.md, gap: 12, borderRadius: radius.lg },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm, flexWrap: 'wrap' },
  arrow: { minWidth: 40, minHeight: 44, justifyContent: 'center', alignItems: 'center' },
  flex: { flex: 1 },
  tabs: { gap: spacing.sm },
  chip: { borderRadius: radius.full, backgroundColor: colors.surface, minHeight: 40, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 12 },
  active: { backgroundColor: teal },
  on: { color: colors.surface, fontWeight: '600', fontSize: typography.sizes.sm },
  heading: { fontSize: typography.sizes.md, fontWeight: '600', color: colors.text },
  body: { color: colors.text, fontSize: typography.sizes.sm, lineHeight: 20 },
  note: { color: colors.textSecondary, fontSize: 13, lineHeight: 19 },
  link: { fontSize: typography.sizes.sm, color: teal, fontWeight: '600' },
  button: { borderRadius: radius.md, padding: 13, alignItems: 'center', borderColor: colors.secondary, borderWidth: 1 },
  buttonText: { fontSize: typography.sizes.sm, fontWeight: '600', color: teal },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  tile: { flexGrow: 1, flexBasis: '45%', padding: 12, gap: 5, backgroundColor: colors.surface, borderWidth: 1,
    borderColor: colors.surface, borderRadius: radius.md },
  selected: { borderColor: teal },
});
