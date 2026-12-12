import React, { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import Svg, { Path } from 'react-native-svg';
import {
  average, duration, mainSleep, numberAt, objectAt, rowsOn, type Report, type Row,
} from '../services/ouraAnalysis';
import { colors, radius, spacing, typography } from '../theme/colors';
import { OuraChart } from './OuraTrends';

function human(value: unknown) {
  if (typeof value !== 'string') return '';
  return value.replace(/^tag_/, '').replaceAll('_', ' ').replace(/^./, s => s.toUpperCase());
}

function clock(value: unknown) {
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) return '';
  return new Date(value).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}

function timeRange(start: unknown, end: unknown) {
  const label = (value: unknown) => {
    if (!clock(value)) return '';
    return new Date(String(value)).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  };
  return [label(start), label(end)].filter(Boolean).join(' – ');
}

function scoreChanges(row: Row) {
  return [['Sleep', 'sleep_score_delta'], ['Readiness', 'readiness_score_delta']].flatMap(([label, key]) => {
    const delta = numberAt(row, key);
    return delta == null ? [] : [`${label} ${delta > 0 ? '+' : ''}${delta}`];
  }).join(' · ');
}

function windowTime(offset: number) {
  const minutes = Math.round(offset / 60 + 1440) % 1440;
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}

function Fact({ name, value }: { name: string; value?: string | number | null }) {
  if (value == null || value === '') return null;
  return (
    <View style={styles.row}>
      <Text style={styles.label}>{name}</Text>
      <Text style={styles.fact}>{value}</Text>
    </View>
  );
}

function Contributors({ row, title }: { row?: Row; title: string }) {
  const data = objectAt(row?.contributors);
  if (!data) return null;
  const values = Object.keys(data).map(k => ({ key: k, n: numberAt(data, k) }))
    .filter((item): item is { key: string; n: number } => item.n != null)
    .sort((a, b) => a.n - b.n);
  if (!values.length) return null;
  return (
    <View style={styles.card}>
      <Text style={styles.title}>{title} contributors</Text>
      {values.map(({ key, n }) => (
        <View key={key} style={styles.row} accessible>
          <Text style={styles.label}>{human(key).replace('Hrv', 'HRV').replace('Rem ', 'REM ')}</Text>
          <View style={styles.track}>
            <View style={{ height: 6, borderRadius: 3, backgroundColor: colors.secondaryDark, width: `${Math.min(100, Math.max(0, n))}%` }} />
          </View>
          <Text style={styles.points}>{Math.round(n)}</Text>
        </View>
      ))}
    </View>
  );
}

function SleepDetail({ periods, timing }: { periods: Row[]; timing?: Row }) {
  const night = mainSleep(periods);
  const phases = typeof night?.sleep_phase_5_min === 'string' ? night.sleep_phase_5_min : '';
  const stages = ['#C8CECC', '#385A76', '#86B6CE', '#9285BB', '#EAA57C'];
  const optimal = objectAt(timing?.optimal_bedtime);
  const start = numberAt(optimal, 'start_offset');
  const end = numberAt(optimal, 'end_offset');
  if (!timing && !periods.length) return null;
  return (
    <View style={styles.card}>
      <Text style={styles.title}>Sleep periods</Text>
      {night && <Fact name="Main sleep" value={[clock(night.bedtime_start), clock(night.bedtime_end)].filter(Boolean).join(' – ')} />}
      {!!phases && (
        <>
          <View style={styles.phases}>
            {Array.from(phases, (phase, i) => (
              <View key={i} style={{ flex: 1, backgroundColor: stages[Number(phase)] ?? stages[0] }} />
            ))}
          </View>
          <View style={styles.legend}>
            {['Deep', 'Light', 'REM', 'Awake'].map((s, i) => (
              <View key={s} style={styles.row}>
                <View style={[styles.dot, { backgroundColor: stages[i + 1] }]} />
                <Text style={styles.note}>{s}</Text>
              </View>
            ))}
          </View>
        </>
      )}
      {numberAt(night, 'time_in_bed') != null && <Fact name="Time in bed" value={duration(Number(night?.time_in_bed))} />}
      <Fact name="Restless periods" value={numberAt(night, 'restless_periods')} />
      {night?.low_battery_alert === true && <Text style={styles.note}>Oura flagged low battery during sleep.</Text>}
      {periods.filter(p => p !== night).map((p, i) => (
        <View key={i} style={{ gap: 4 }}>
          <Fact name={`${human(p.type)} · ${clock(p.bedtime_start)}`} value={numberAt(p, 'total_sleep_duration') != null
            ? duration(Number(p.total_sleep_duration)) : clock(p.bedtime_end)} />
          {!!scoreChanges(p) && <Text style={styles.note}>Oura score changes: {scoreChanges(p)}</Text>}
        </View>
      ))}
      {start != null && end != null && <Fact name="Oura bedtime window" value={`${windowTime(start)} – ${windowTime(end)}`} />}
      <Fact name="Oura guidance" value={human(timing?.recommendation ?? timing?.status)} />
      <Text style={styles.note}>Nightly trends use the longest main sleep that Oura assigned to this date. Naps are listed separately.</Text>
    </View>
  );
}

export function OuraDetails({ report, day }: { report: Report; day: string }) {
  const activity = rowsOn(report, 'daily_activity', day)[0];
  const stress = rowsOn(report, 'daily_stress', day)[0];
  const resilience = rowsOn(report, 'daily_resilience', day)[0];
  const rest = rowsOn(report, 'rest_mode_period', day)[0];
  const workouts = rowsOn(report, 'workout', day);
  const sessions = rowsOn(report, 'session', day);
  const tags = rowsOn(report, 'enhanced_tag', day).map(r => ({
    name: human(r.custom_name ?? r.tag_type_code), time: timeRange(r.start_time, r.end_time),
  }));
  for (const row of rowsOn(report, 'tag', day)) {
    if (Array.isArray(row.tags)) {
      for (const tag of row.tags) tags.push({ name: human(tag), time: timeRange(row.timestamp, null) });
    }
  }
  return (
    <>
      {(stress || resilience || rest) && (
        <View style={styles.card}>
          <Text style={styles.title}>Recovery</Text>
          <Fact name="Stress" value={human(stress?.day_summary)} />
          <Fact name="Resilience" value={human(resilience?.level)} />
          {rest && <Fact name="Rest mode" value={timeRange(rest.start_time, rest.end_time) || 'Active on this date'} />}
          {report.scopes.includes('tag') && Array.isArray(rest?.episodes) && rest.episodes.map((value, i) => {
            const episode = objectAt(value);
            if (!String(episode?.timestamp).startsWith(day) || !Array.isArray(episode?.tags)) return null;
            return <Fact key={i} name={`Rest · ${clock(episode.timestamp)}`} value={episode.tags.map(human).join(', ')} />;
          })}
        </View>
      )}
      <SleepDetail periods={rowsOn(report, 'sleep', day)} timing={rowsOn(report, 'sleep_time', day)[0]} />
      <Contributors title="Readiness" row={rowsOn(report, 'daily_readiness', day)[0]} />
      <Contributors title="Sleep" row={rowsOn(report, 'daily_sleep', day)[0]} />
      <Contributors title="Activity" row={activity} />
      <Contributors title="Resilience" row={resilience} />
      {(workouts.length + sessions.length + tags.length > 0 || activity) && (
        <View style={styles.card}>
          <Text style={styles.title}>Activity and journal</Text>
          <Fact name="Inactivity alerts" value={numberAt(activity, 'inactivity_alerts')} />
          {numberAt(activity, 'target_calories') != null &&
            <Fact name="Activity goal" value={`${activity.target_calories} kcal`} />}
          {numberAt(activity, 'target_meters') != null && <Fact name="Walking equivalent goal" value={`${activity.target_meters} m`} />}
          {numberAt(activity, 'meters_to_target') != null && <Fact name="Distance to goal" value={`${activity.meters_to_target} m`} />}
          {['high_activity', 'medium_activity', 'low_activity', 'sedentary'].map(level =>
            <Fact key={level} name={`${human(level)} · MET-min`} value={numberAt(activity, `${level}_met_minutes`)} />)}
          {[...workouts, ...sessions].sort((a, b) => String(a.start_datetime).localeCompare(String(b.start_datetime))).map((r, i) => {
            const elapsed = Date.parse(String(r.end_datetime)) - Date.parse(String(r.start_datetime));
            const detail = [typeof r.label === 'string' && r.label, human(r.source), human(r.intensity), human(r.mood), elapsed > 0 && duration(elapsed / 1000),
              typeof r.distance === 'number' && `${(r.distance / 1000).toFixed(2)} km`,
              typeof r.calories === 'number' && `${Math.round(r.calories)} kcal`].filter(Boolean);
            return <Fact key={i} name={`${clock(r.start_datetime)} · ${human(r.activity ?? r.type)}`} value={detail.join(' · ') || '—'} />;
          })}
          {tags.length > 0 && <Text style={styles.title}>Tags</Text>}
          {tags.map(({ name, time }, i) => <Fact key={i} name={name} value={time || 'Time unknown'} />)}
          {!!workouts.length && <Text style={styles.note}>Viewing a workout here does not import it into ZenRun.</Text>}
        </View>
      )}
    </>
  );
}

function SampleSeries({ data, label, unit, allowZero = false }: {
  data: unknown; label: string; unit: string; allowZero?: boolean;
}) {
  const [selected, setSelected] = useState<number>();
  const series = objectAt(data);
  if (!Array.isArray(series?.items)) return null;
  const values = series.items.map(n => typeof n === 'number' && Number.isFinite(n) && (n > 0 || (allowZero && n === 0)) ? n : null);
  const valid = values.filter((n): n is number => n != null);
  if (!valid.length) return null;
  const range = `${Number(Math.min(...valid).toFixed(2))} – ${Number(Math.max(...valid).toFixed(2))} ${unit}`;
  const time = Date.parse(String(series.timestamp)) + (selected ?? 0) * Number(series.interval) * 1000;
  const sample = selected == null ? null : values[selected];
  const detail = selected != null && Number.isFinite(time)
    ? `${clock(new Date(time).toISOString())} · ${sample == null ? 'No reading' : `${Number(sample.toFixed(2))} ${unit}`}` : range;
  return (
    <>
      <Fact name={label} value={detail} />
      <OuraChart label={`${label}, ${detail}`} values={values} selected={selected} select={setSelected} />
      <Text style={styles.note}>From {clock(series.timestamp)}{typeof series.interval === 'number'
        ? ` · ${series.interval} sec intervals` : ''}</Text>
    </>
  );
}

// One SVG path per category instead of thousands of native views per night.
function Timeline({ title, data, labels, start, interval }: {
  title: string; data: unknown; labels: string[]; start: unknown; interval: number;
}) {
  const [width, setWidth] = useState(0);
  const [index, setIndex] = useState(0);
  if (typeof data !== 'string' || !data.length) return null;
  const paths = labels.map(() => '');
  const palette = ['#B6BDBC', '#375774', '#73A8CE', '#8B75B8', '#DD8957', '#B64E36'];
  for (let i = 0; i < data.length; i++) {
    const code = Number(data[i]);
    if (labels[code]) paths[code] += `M${i} 0h1v1h-1Z`;
  }
  const position = Math.min(index, data.length - 1);
  const time = Date.parse(String(start)) + position * interval * 1000;
  const label = `${Number.isFinite(time) ? clock(new Date(time).toISOString()) : `Sample ${position + 1}`} · ${labels[Number(data[position])] || 'Unknown'}`;
  return (
    <>
      <Fact name={title} value={label} />
      <Pressable accessibilityRole="adjustable" accessibilityLabel={`${title}, ${label}`}
        accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
        onAccessibilityAction={e => setIndex(Math.max(0, Math.min(data.length - 1,
          position + (e.nativeEvent.actionName === 'increment' ? 1 : -1))))}
        onLayout={e => setWidth(e.nativeEvent.layout.width)}
        onPress={e => setIndex(Math.max(0, Math.floor(e.nativeEvent.locationX * data.length / Math.max(1, width))))}>
        <Svg height={32} width="100%" viewBox={`0 0 ${data.length} 1`} preserveAspectRatio="none" pointerEvents="none">
          {paths.map((d, i) => d ? <Path key={i} d={d} fill={palette[i]} /> : null)}
        </Svg>
        <View pointerEvents="none" style={[styles.marker, { left: `${position * 100 / data.length}%` }]} />
      </Pressable>
      <View style={styles.legend}>
        {labels.map((name, i) => name ? (
          <View key={name} style={styles.row}>
            <View style={[styles.dot, { backgroundColor: palette[i] }]} />
            <Text style={styles.note}>{name}</Text>
          </View>
        ) : null)}
      </View>
    </>
  );
}

export function OuraSamples({ report }: { report: Report }) {
  const [hour, setHour] = useState<number>();
  const pulses = report.rows.heartrate ?? [];
  const night = mainSleep(report.rows.sleep ?? []);
  const activity = report.rows.daily_activity?.[0];
  const perHour: number[][] = Array.from({ length: 24 }, () => []);
  for (const sample of pulses) {
    const bpm = numberAt(sample, 'bpm');
    const hour = new Date(String(sample.timestamp)).getHours();
    if (bpm != null && bpm > 0) perHour[hour]?.push(bpm);
  }
  const bpm = perHour.flat();
  const battery = [...(report.rows.ring_battery_level ?? [])].sort((a, b) =>
    Date.parse(String(b.timestamp)) - Date.parse(String(a.timestamp)))[0];
  return (
    <View style={styles.card}>
      <Text style={styles.title}>Movement and intensity</Text>
      <Text style={styles.note}>Tap a strip to check the time and reading. Sleep intervals are 30 seconds. Activity intervals are five minutes.</Text>
      <Timeline title="Sleep stages" data={night?.sleep_phase_30_sec} start={night?.bedtime_start} interval={30}
        labels={['', 'Deep', 'Light', 'REM', 'Awake']} />
      <Timeline title="Movement" data={night?.movement_30_sec} start={night?.bedtime_start} interval={30}
        labels={['', 'Still', 'Restless', 'Tossing', 'Active']} />
      {!night?.movement_30_sec && <Text style={styles.note}>{report.issues.sleep ? 'Sleep details unavailable.' : 'No overnight movement samples.'}</Text>}
      <Timeline title="Activity" data={activity?.class_5_min} start={activity?.timestamp} interval={300}
        labels={['Ring off', 'Rest', 'Inactive', 'Low', 'Medium', 'High']} />
      {report.issues.daily_activity && <Text style={styles.note}>Activity details unavailable.</Text>}
      <SampleSeries label="Energy use relative to rest" data={activity?.met} unit="MET" allowZero />
      {report.issues.session && <Text style={styles.note}>Session samples unavailable.</Text>}
      {report.rows.session?.map((session, i) => (
        <View key={i} style={{ gap: 8 }}>
          <Text style={styles.title}>{human(session.type)} · {clock(session.start_datetime)}</Text>
          {report.scopes.includes('heartrate') && <>
            <SampleSeries data={session.heart_rate} label="Session pulse" unit="bpm" />
            <SampleSeries data={session.heart_rate_variability} label="Session HRV" unit="ms" />
          </>}
          <SampleSeries data={session.motion_count} label="Movement" unit="motions" allowZero />
        </View>
      ))}
      {report.scopes.includes('heartrate') && (
        <>
          <Text style={styles.title}>Hourly heart rate</Text>
          {bpm.length > 0 ? (
            <>
              <OuraChart values={perHour.map(hour => average(hour).mean)} selected={hour} select={setHour}
                label={`Heart rate ranged from ${Math.min(...bpm)} to ${Math.max(...bpm)} bpm`} />
              <View style={[styles.row, { justifyContent: 'space-between' }]}>
                {['00:00', '06:00', '12:00', '18:00', '23:00'].map(h => <Text key={h} style={styles.note}>{h}</Text>)}
              </View>
              <Fact name={`${bpm.length} samples`} value={`${Math.min(...bpm)} – ${Math.max(...bpm)} bpm`} />
              <Text style={styles.note}>Tap an hourly average for individual readings in iPhone time. Gaps indicate missing readings.</Text>
              {hour != null && pulses.filter(p => new Date(String(p.timestamp)).getHours() === hour).map((p, i) => (
                <Fact key={i} name={`${clock(p.timestamp)} · ${human(p.source)}`} value={`${p.bpm} bpm`} />
              ))}
            </>
          ) : <Text style={styles.note}>{report.issues.heartrate ? 'Heart rate unavailable.' : 'No heart rate samples.'}</Text>}
          <SampleSeries data={night?.heart_rate} label="Sleeping heart rate" unit="bpm" />
          <SampleSeries data={night?.hrv} label="Overnight HRV" unit="ms" />
          {!!report.issues.sleep && <Text style={styles.note}>Overnight samples unavailable.</Text>}
        </>
      )}
      <Fact name="Ring battery" value={typeof battery?.level === 'number'
        ? `${battery.level}% at ${clock(battery.timestamp)}${battery.charging ? ' · Charging' : battery.in_charger ? ' · On charger' : ''}`
        : report.issues.ring_battery_level ? 'Unavailable' : 'No sample'} />
    </View>
  );
}

const styles = StyleSheet.create({
  card: { backgroundColor: colors.surface, borderRadius: radius.lg, padding: spacing.md, gap: 12 },
  title: { fontWeight: '600', color: colors.text, fontSize: typography.sizes.md },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  label: { flex: 1, color: colors.textSecondary, fontSize: typography.sizes.sm },
  fact: { maxWidth: '60%', textAlign: 'right', color: colors.text, fontSize: typography.sizes.sm, fontWeight: '500' },
  points: { width: 32, textAlign: 'right', color: colors.text, fontVariant: ['tabular-nums'] },
  track: { width: '33%', height: 6, borderRadius: 3, backgroundColor: colors.surfaceAlt },
  note: { fontSize: typography.sizes.xs, lineHeight: 18, color: colors.textSecondary },
  phases: { height: 22, borderRadius: 6, overflow: 'hidden', flexDirection: 'row' },
  legend: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  marker: { position: 'absolute', height: 34, width: 2, backgroundColor: colors.text, top: -1 },
});
