// Only the reader sees individual samples. Screens get a summary or no data.
export type HealthWindow = { startDate: Date; endDate: Date };
export type StepDay = { date: Date; steps: number | null; today: boolean; source?: string };
export type JournalValues = {
  ouraScores: { readiness: number | null; sleep: number | null; activity: number | null };
  steps: StepDay[];
  sleep: number; // minutes asleep
  restingHeartRate: number; // latest bpm that day
  hrv: number; // latest heart rate variability (SDNN) in milliseconds
  strength: number; // completed sessions
  weight: number; // change in pounds, the journal's existing unit
};
export type Metric = keyof JournalValues;
export type Reading<K extends Metric> = {
  window: HealthWindow;
  source: string;
  sources?: string[];
  // Local midnights only, for matching strength days to subsequent runs.
  strengthDays?: number[];
  latest: Date;
  value: JournalValues[K] | null; // e.g. one weigh-in isn't a trend
};

export type JournalReader<K extends Metric> = {
  providerId: string;
  providerName: string;
  available: () => boolean;
  requestAccess: () => Promise<boolean>;
  disconnect?: () => Promise<boolean>;
  read: (window: HealthWindow) => Promise<Reading<K> | null>;
};

// One selected provider per metric. Never silently combine a direct feed with
// that same device's records forwarded through the platform health store.
export type JournalReaders = { [K in Metric]?: JournalReader<K> };
export type JournalChoices = Partial<Record<Metric, string>>;

export function journalPreferenceKey(account: number) {
  return `@zenrun/journal-health/v1/${account}`;
}

export function selectedReader<K extends Metric>(
  readers: JournalReaders, choices: JournalChoices | undefined, metric: K,
): JournalReader<K> | undefined {
  const reader = readers[metric];
  return reader && choices?.[metric] === reader.providerId ? reader : undefined;
}

export function journalWeekStart(anchor: Date): Date {
  const monday = new Date(anchor);
  monday.setDate(monday.getDate() - (monday.getDay() + 6) % 7);
  monday.setHours(0, 0, 0, 0);
  return monday;
}

// A historical review includes the selected local day, never any of the next
// day. Leave today's anchor unset so refresh always reads up to the current time.
export function reviewAnchor(day: number, today: number): number | undefined {
  if (day >= today) return undefined;
  return new Date(day).setHours(23, 59, 59, 999);
}

export function journalWindow(metric: Metric, anchor: Date): HealthWindow {
  const endDate = new Date(anchor);
  if (metric === 'ouraScores' || metric === 'restingHeartRate' || metric === 'hrv') {
    const startDate = new Date(anchor);
    startDate.setHours(0, 0, 0, 0);
    return { startDate, endDate };
  }
  if (metric !== 'sleep') return { startDate: journalWeekStart(anchor), endDate };
  const startDate = new Date(anchor);
  startDate.setDate(startDate.getDate() - 1);
  startDate.setHours(18, 0, 0, 0);
  if (endDate.getHours() >= 12) endDate.setHours(12, 0, 0, 0);
  return { startDate, endDate };
}

export function journalTimestamp(stamp: string | null | undefined): number | null {
  if (!stamp || !/[T ]\d\d:\d\d/.test(stamp)) return null;
  // Legacy API dates without a suffix are UTC.
  const time = Date.parse(/Z$|[+-]\d\d:?\d\d$/i.test(stamp) ? stamp : `${stamp}Z`);
  return Number.isFinite(time) ? time : null;
}

export function runStart(run: {
  started_at?: string | null;
  completed_at?: string | null;
  ended_at?: string | null;
  duration_seconds: number;
  source?: string | null;
}): number | null {
  const time = journalTimestamp(run.started_at || run.completed_at || run.ended_at);
  if (time == null) return null;
  if (run.started_at) return time;
  if (run.source === 'manual' || !(run.duration_seconds > 0)) return null;
  return time - run.duration_seconds * 1000;
}

type Sample = { date: Date; source: string };

function summarise<K extends Metric>(
  window: HealthWindow, samples: Sample[], value: JournalValues[K] | null,
): Reading<K> | null {
  if (!samples.length) return null;
  const latest = samples.reduce((a, b) => a.date > b.date ? a : b);
  const sources = [...new Set(samples.map(s => s.source))];
  return { window, value, latest: latest.date, sources, source: sources.length > 1 ? 'Multiple sources' : latest.source };
}

type Interval = Sample & { end: Date };

export function latestHeartReading<K extends 'restingHeartRate' | 'hrv'>(
  window: HealthWindow, samples: (Interval & { quantity: number })[],
): Reading<K> | null {
  // A later measurement on the same day must never appear as pre-run context.
  const latest = samples.filter(s => s.date >= window.startDate && s.end >= s.date && s.end <= window.endDate
    && Number.isFinite(s.quantity) && s.quantity > 0).sort((a, b) => +b.end - +a.end)[0];
  if (!latest) return null;
  return { window, latest: latest.end, source: latest.source, value: Math.round(latest.quantity) };
}

export function sleepSummary(window: HealthWindow, asleep: Interval[]): Reading<'sleep'> | null {
  const samples: Sample[] = [];
  let through = +window.startDate;
  let duration = 0;
  for (const s of [...asleep].sort((a, b) => +a.date - +b.date)) {
    const start = Math.max(+window.startDate, +s.date);
    const end = Math.min(+window.endDate, +s.end);
    if (!(end > start)) continue;
    // Sleep stages, generic asleep records and other devices can overlap.
    duration += Math.max(0, end - Math.max(start, through));
    through = Math.max(through, end);
    samples.push({ date: new Date(end), source: s.source });
  }
  return summarise<'sleep'>(window, samples, Math.round(duration / 60000));
}

export function stepSummary(window: HealthWindow, totals: (Sample & { steps: number })[]): Reading<'steps'> | null {
  const days: StepDay[] = Array.from({ length: 7 }, (_, i) => {
    const date = new Date(window.startDate);
    date.setDate(date.getDate() + i);
    return { date, steps: null, today: date.toDateString() === window.endDate.toDateString() };
  });
  const samples: Sample[] = [];
  for (const total of totals) {
    if (total.date > window.endDate || !Number.isFinite(total.steps) || total.steps < 0) continue;
    const day = days.find(d => d.date.toDateString() === total.date.toDateString());
    if (!day) continue;
    day.steps = Math.round(total.steps);
    day.source = total.source;
    samples.push(total);
  }
  return summarise<'steps'>(window, samples, days);
}

export function strengthSummary(window: HealthWindow, workouts: (Interval & { uuid: string })[]): Reading<'strength'> | null {
  const sessions = new Map<string, Interval>();
  for (const w of workouts) {
    if (w.uuid && w.date >= window.startDate && w.end > w.date && w.end <= window.endDate) {
      sessions.set(w.uuid, w);
    }
  }
  const rows = [...sessions.values()];
  const result = summarise<'strength'>(window, rows, sessions.size);
  if (result) result.strengthDays = [...new Set(rows.map(s => new Date(s.end).setHours(0, 0, 0, 0)))];
  return result;
}

export function weightSummary(window: HealthWindow, weights: (Sample & { lbs: number })[]): Reading<'weight'> | null {
  const daily = new Map<string, Sample & { lbs: number }>();
  for (const w of weights) {
    if (!(w.date >= window.startDate && w.date <= window.endDate) || !Number.isFinite(w.lbs) || w.lbs <= 0) continue;
    const key = w.date.toDateString();
    const previous = daily.get(key);
    if (!previous || previous.date < w.date) daily.set(key, w);
  }
  const days = [...daily.values()].sort((a, b) => +a.date - +b.date);
  const change = days.length < 2 ? null : Number((days[days.length - 1].lbs - days[0].lbs).toFixed(1));
  return summarise<'weight'>(window, days, change);
}
