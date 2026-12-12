// Oura days are the provider's calendar dates. Do not redistribute overnight
// samples by their UTC timestamps or combine them with HealthKit measurements.
export const extraScopes = [
  ['heartrate', 'Heart rate throughout the day'],
  ['spo2', 'Blood oxygen and breathing disturbances'],
  ['heart_health', 'Cardiovascular age and VO₂ max'],
  ['workout', 'Workouts'],
  ['session', 'Sessions, movement and meditation'],
  ['tag', 'Tags, including times and custom names'],
] as const;
export type OuraScope = 'daily' | typeof extraScopes[number][0];

// One allowlist for both the transport and the coverage display.
export const collections = {
  daily_readiness: ['daily', 'Readiness'],
  daily_sleep: ['daily', 'Sleep score'],
  daily_activity: ['daily', 'Activity'],
  sleep: ['daily', 'Sleep periods'],
  daily_stress: ['daily', 'Stress'],
  daily_resilience: ['daily', 'Resilience'],
  sleep_time: ['daily', 'Bedtime guidance'],
  rest_mode_period: ['daily', 'Rest mode'],
  daily_spo2: ['spo2', 'Blood oxygen'],
  daily_cardiovascular_age: ['heart_health', 'Cardiovascular age'],
  vO2_max: ['heart_health', 'VO₂ max'],
  workout: ['workout', 'Workouts'],
  session: ['session', 'Sessions'],
  enhanced_tag: ['tag', 'Tags'],
  tag: ['tag', 'Legacy tags'],
  ring_configuration: ['daily', 'Ring information'],
  heartrate: ['heartrate', 'Heart rate'],
  ring_battery_level: ['daily', 'Ring battery'],
} as const;
export type Collection = keyof typeof collections;
export const collectionKeys = Object.keys(collections) as Collection[];
export type Row = Record<string, unknown>;
export type Report = {
  scopes: OuraScope[];
  rows: Partial<Record<Collection, Row[]>>;
  issues: Partial<Record<Collection, 'permission' | 'limited' | 'failed'>>;
};

export function dayString(d: Date) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function shiftDay(day: string, delta: number) {
  const d = new Date(`${day}T12:00:00`);
  d.setDate(d.getDate() + delta);
  return dayString(d);
}

export function numberAt(row: Row | undefined, field: string): number | null {
  const value = row?.[field];
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

export function objectAt(value: unknown): Row | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Row : undefined;
}

export function rowsOn(report: Report, collection: Collection, day: string) {
  return (report.rows[collection] ?? []).filter(row => {
    if (collection === 'ring_configuration') return true;
    if (collection === 'rest_mode_period' || collection === 'enhanced_tag') {
      return typeof row.start_day === 'string' && row.start_day <= day &&
        (typeof row.end_day === 'string' ? row.end_day >= day
          : collection === 'rest_mode_period' || row.start_day === day);
    }
    return row.day === day;
  });
}

export function mainSleep(periods: Row[]) {
  // Do not count a nap as a night's sleep or sum overlapping versions.
  return periods.filter(p => p.type === 'long_sleep').sort((a, b) =>
    (numberAt(b, 'total_sleep_duration') ?? 0) - (numberAt(a, 'total_sleep_duration') ?? 0))[0] as Row | undefined;
}

export const metrics = {
  readiness: ['Readiness', 'daily_readiness', 'score', 'pts'],
  sleep: ['Sleep score', 'daily_sleep', 'score', 'pts'],
  activity: ['Activity score', 'daily_activity', 'score', 'pts'],
  duration: ['Time asleep', 'sleep', 'total_sleep_duration', 'duration'],
  deep: ['Deep sleep', 'sleep', 'deep_sleep_duration', 'duration'],
  rem: ['REM sleep', 'sleep', 'rem_sleep_duration', 'duration'],
  light: ['Light sleep', 'sleep', 'light_sleep_duration', 'duration'],
  awake: ['Awake', 'sleep', 'awake_time', 'duration'],
  efficiency: ['Efficiency', 'sleep', 'efficiency', '%'],
  latency: ['Time to fall asleep', 'sleep', 'latency', 'duration'],
  hrv: ['Night HRV', 'sleep', 'average_hrv', 'ms'],
  pulse: ['Sleeping heart rate', 'sleep', 'average_heart_rate', 'bpm'],
  low: ['Lowest heart rate', 'sleep', 'lowest_heart_rate', 'bpm'],
  breath: ['Breathing rate', 'sleep', 'average_breath', '/min'],
  temp: ['Temperature deviation', 'daily_readiness', 'temperature_deviation', '°C'],
  tempTrend: ['Temperature trend deviation', 'daily_readiness', 'temperature_trend_deviation', '°C'],
  stress: ['High stress', 'daily_stress', 'stress_high', 'duration'],
  recovery: ['High recovery', 'daily_stress', 'recovery_high', 'duration'],
  steps: ['Steps', 'daily_activity', 'steps', ''],
  active: ['Active energy', 'daily_activity', 'active_calories', 'kcal'],
  total: ['Total energy', 'daily_activity', 'total_calories', 'kcal'],
  high: ['High activity', 'daily_activity', 'high_activity_time', 'duration'],
  medium: ['Medium activity', 'daily_activity', 'medium_activity_time', 'duration'],
  easy: ['Low activity', 'daily_activity', 'low_activity_time', 'duration'],
  sitting: ['Sedentary', 'daily_activity', 'sedentary_time', 'duration'],
  resting: ['Resting', 'daily_activity', 'resting_time', 'duration'],
  equivalent: ['Equivalent walking distance', 'daily_activity', 'equivalent_walking_distance', 'm'],
  off: ['Ring off', 'daily_activity', 'non_wear_time', 'duration'],
  oxygen: ['Blood oxygen', 'daily_spo2', 'spo2_percentage', '%'],
  breathing: ['Breathing disturbance index', 'daily_spo2', 'breathing_disturbance_index', ''],
  age: ['Vascular age', 'daily_cardiovascular_age', 'vascular_age', 'yr'],
  wave: ['Pulse wave velocity', 'daily_cardiovascular_age', 'pulse_wave_velocity', 'm/s'],
  vo2: ['VO₂ max', 'vO2_max', 'vo2_max', 'ml/kg/min'],
} as const;
export type MetricKey = keyof typeof metrics;

export function dayValue(report: Report, key: MetricKey, day: string) {
  const [, collection, field, unit] = metrics[key];
  const rows = rowsOn(report, collection, day);
  const row = collection === 'sleep' ? mainSleep(rows) : rows[0];
  const n = key === 'oxygen' ? numberAt(objectAt(row?.spo2_percentage), 'average') : numberAt(row, field);
  if (n == null || (key !== 'temp' && n < 0) || ((unit === 'pts' || unit === '%') && n > 100)) return null;
  return n;
}

export function duration(seconds: number) {
  const m = Math.round(seconds / 60);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
}

export function displayMetric(key: MetricKey, n: number | null) {
  if (n == null) return '—';
  const unit = metrics[key][3];
  if (unit === 'duration') return duration(n);
  const decimals = key === 'temp' ? 2 : key === 'steps' ? 0 : 1;
  return `${Number(n.toFixed(decimals)).toLocaleString()}${unit === '%' ? '%' : unit ? ` ${unit}` : ''}`;
}

export function average(values: (number | null)[]) {
  const valid = values.filter((v): v is number => v != null && Number.isFinite(v));
  return { count: valid.length, mean: valid.length ? valid.reduce((sum, v) => sum + v, 0) / valid.length : null };
}

export function trend(report: Report, key: MetricKey, end: string, length: number) {
  const series = Array.from({ length: length * 2 }, (_, i) => {
    const day = shiftDay(end, i + 1 - length * 2);
    return { day, value: dayValue(report, key, day) };
  });
  const current = average(series.slice(length).map(p => p.value));
  const previous = average(series.slice(0, length).map(p => p.value));
  // Do not make a comparison from a handful of unrepresentative days.
  const change = current.mean != null && previous.mean != null &&
    Math.min(current.count, previous.count) >= Math.ceil(length / 2)
    ? current.mean - previous.mean : null;
  return { series: series.slice(length), current, previous, change };
}

// Pair by Oura day, never by the position of records in two sparse responses.
export function nightlyComparison(report: Report, end: string, length: number,
  factor: 'duration' | 'steps' | 'stress', outcome: 'hrv' | 'pulse' | 'readiness') {
  const pairs: { x: number; y: number }[] = [];
  for (let i = 0; i < length; i++) {
    const night = shiftDay(end, -i);
    const x = dayValue(report, factor, factor === 'duration' ? night : shiftDay(night, -1));
    const y = dayValue(report, outcome, night);
    if (x != null && y != null) pairs.push({ x, y });
  }
  const sorted = pairs.map(p => p.x).sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length < 10) return null;
  const median = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  const below = average(pairs.filter(p => p.x < median).map(p => p.y));
  const above = average(pairs.filter(p => p.x >= median).map(p => p.y));
  if (Math.min(below.count, above.count) < 5) return null;
  return { median, below, above };
}
