import { average, dayString, dayValue, mainSleep, numberAt, shiftDay, type Report, type Row } from './ouraAnalysis';
import { journalTimestamp, runStart, type JournalReader } from './journalHealth';
import { gymApi, runApi, walkApi, type Run, type Walk } from './api';

export type Horizon = 30 | 90 | 180;
type Activity = { start: number; end: number; seconds: number; km: number; mood: string | null };
type Journal = {
  runs: Activity[] | null;
  walks: Activity[] | null;
  strength: string[] | null;
  apple: string[] | null;
};

function activity(row: Run | Walk): Activity[] {
  const start = runStart(row);
  const seconds = row.duration_seconds;
  if (start == null || !Number.isFinite(seconds) || seconds <= 0) return [];
  const finish = 'completed_at' in row ? row.completed_at : row.ended_at;
  const recordedEnd = journalTimestamp(finish);
  const end = recordedEnd != null && recordedEnd > start ? recordedEnd : start + seconds * 1000;
  return [{ start, end, seconds, km: row.distance_km, mood: row.mood }];
}

// The existing journal endpoints are newest first. Keep only the fields needed
// on the phone. A failed page must not turn missing history into rest days.
async function pages<T extends { id: number }, U>(
  load: (offset: number) => Promise<T[]>, stamp: (row: T) => string | null,
  select: (row: T) => U[], since: Date, signal: AbortSignal,
): Promise<U[] | null> {
  const seen = new Set<number>();
  const items: U[] = [];
  try {
    for (let offset = 0; !signal.aborted; offset += 100) {
      const page = await load(offset);
      const before = seen.size;
      for (const row of page) {
        if (seen.has(row.id)) continue;
        seen.add(row.id);
        items.push(...select(row));
      }
      if (page.length < 100) return items;
      const last = journalTimestamp(stamp(page[page.length - 1]));
      if (last != null && last < +since) return items;
      if (seen.size === before) break;
    }
  } catch { /* Independent sources remain usable. */ }
  return null;
}

export async function journalHistory(end: string, strength: JournalReader<'strength'> | undefined,
  signal: AbortSignal): Promise<Journal> {
  const startDate = new Date(`${shiftDay(end, -180)}T00:00:00`);
  const endDate = new Date(`${end}T23:59:59.999`);
  const inRange = (time: number) => time >= +startDate && time <= +endDate;
  const select = (row: Run | Walk) => activity(row).filter(a => inRange(a.start));
  const [runs, walks, gym, apple] = await Promise.all([
    pages(skip => runApi.getAll({ limit: 100, skip }), r => r.completed_at, select, startDate, signal),
    pages(offset => walkApi.list(100, offset), w => w.started_at, select, startDate, signal),
    pages(offset => gymApi.getAll(100, offset), g => g.completed_at, g => {
      const date = journalTimestamp(g.completed_at);
      return date != null && inRange(date) ? [dayString(new Date(date))] : [];
    }, startDate, signal),
    strength ? strength.read({ startDate, endDate })
      .then(r => (r?.strengthDays ?? []).map(t => dayString(new Date(t)))).catch(() => null) : [],
  ]);
  return { runs, walks, strength: gym, apple };
}

function nightsByDay(report: Report) {
  const nights = new Map<string, Row>();
  for (const row of report.rows.sleep ?? []) {
    if (row.type !== 'long_sleep' || typeof row.day !== 'string') continue;
    const existing = nights.get(row.day);
    nights.set(row.day, existing ? mainSleep([existing, row])! : row);
  }
  return nights;
}

// Use the wall clock encoded by Oura. A switch from 23:55 to 00:05 is 10
// minutes, even across a daylight saving change. Never bridge a missing night.
function bedtime(night?: Row) {
  const match = /T([01]\d|2[0-3]):([0-5]\d)/.exec(String(night?.bedtime_start));
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
}

const measures = ['readiness', 'hrv', 'low', 'duration', 'bedtime', 'vo2', 'wave', 'age', 'high', 'stress'] as const;
export function baselines(report: Report, end: string, horizon: Horizon) {
  const nights = nightsByDay(report);
  return measures.map(key => {
    const fitness = key === 'vo2' || key === 'wave' || key === 'age';
    const recentDays = fitness ? 30 : 7;
    function reading(day: string) {
      if (key !== 'bedtime') {
        const value = dayValue(report, key, day);
        return value === 0 && (fitness || ['low', 'hrv', 'duration'].includes(key)) ? null : value;
      }
      const a = bedtime(nights.get(day));
      const b = bedtime(nights.get(shiftDay(day, -1)));
      if (a == null || b == null) return null;
      const diff = Math.abs(a - b);
      return Math.min(diff, 1440 - diff);
    }
    const values = Array.from({ length: recentDays + horizon }, (_, i) => reading(shiftDay(end, -i)));
    const recent = average(values.slice(0, recentDays));
    const usual = average(values.slice(recentDays));
    const enough = fitness ? Math.min(recent.count, usual.count) >= 2
      : recent.count >= 4 && usual.count >= horizon / 2;
    return { key, recentDays, recent, usual, change: enough ? recent.mean! - usual.mean! : null };
  });
}

type Observation = { group: boolean; value: number };
function compare(pairs: Observation[]) {
  const group = average(pairs.filter(p => p.group).map(p => p.value));
  const other = average(pairs.filter(p => !p.group).map(p => p.value));
  return { group, other, difference: Math.min(group.count, other.count) >= 5 ? group.mean! - other.mean! : null };
}

function byDay(rows: Activity[]) {
  const groups = new Map<string, Activity[]>();
  for (const row of rows) {
    const day = dayString(new Date(row.start));
    const list = groups.get(day) ?? [];
    list.push(row);
    groups.set(day, list);
  }
  return groups;
}

function positive(row: Row | undefined, key: string) {
  const n = numberAt(row, key);
  return n != null && n > 0 ? n : null;
}

function pace(run: Activity) { return run.seconds / run.km; }

export function activityPatterns(report: Report, journal: Journal, end: string, horizon: Horizon) {
  const nights = nightsByDay(report);
  const runs = byDay(journal.runs ?? []);
  const walks = byDay(journal.walks ?? []);
  const strength = new Set([...(journal.strength ?? []), ...(journal.apple ?? [])]);
  for (const row of report.rows.workout ?? []) {
    if (/^(strength_training|weight_training|weightlifting|strength|traditional_strength_training|functional_strength_training)$/i.test(String(row.activity))) {
      const finish = Date.parse(String(row.end_datetime));
      if (finish > Date.parse(String(row.start_datetime))) strength.add(dayString(new Date(finish)));
    }
  }
  const evening: Observation[] = [], longWalk: Observation[] = [], nextPace: Observation[] = [], tough: Observation[] = [];
  const bands = new Map<number, { run: Activity; night: Row }[]>();
  for (let i = 0; i < horizon; i++) {
    const day = shiftDay(end, -i);
    const previous = shiftDay(day, -1);
    const night = nights.get(day);
    const start = Date.parse(String(night?.bedtime_start));
    const wake = Date.parse(String(night?.bedtime_end));
    const duration = positive(night, 'total_sleep_duration');
    const hrv = positive(night, 'average_hrv');
    const priorRuns = runs.get(previous) ?? [];
    const priorWalks = walks.get(previous) ?? [];
    if (start < wake && dayString(new Date(wake)) === day) {
      // A workout overlapping sleep is ambiguous; do not put it in either group.
      if (duration != null && priorRuns.every(r => r.end <= start)) {
        evening.push({ group: priorRuns.some(r => new Date(r.start).getHours() >= 18), value: duration });
      }
      if (hrv != null && priorWalks.every(w => w.end <= start)) {
        longWalk.push({ group: priorWalks.some(w => w.seconds >= 3600), value: hrv });
      }
    }
    // One run per day avoids counting the same night twice.
    const run = runs.get(day)?.filter(r => Number.isFinite(r.km) && r.km >= 1)
      .sort((a, b) => b.km - a.km)[0];
    if (!run) continue;
    nextPace.push({ group: strength.has(previous), value: pace(run) });
    if (!night || !(start < wake && wake <= run.start) || dayString(new Date(wake)) !== day) continue;
    const low = positive(night, 'lowest_heart_rate');
    if (low != null && ['tough', 'strong', 'easy', 'zen', 'good', 'great'].includes(run.mood ?? '')) {
      const prior = average(Array.from({ length: 30 }, (_, j) =>
        positive(nights.get(shiftDay(day, -j - 1)), 'lowest_heart_rate')));
      if (prior.count >= 15) tough.push({ group: low > prior.mean!, value: run.mood === 'tough' ? 100 : 0 });
    }
    const km = Math.round(run.km * 2) / 2;
    const band = bands.get(km) ?? [];
    band.push({ run, night });
    bands.set(km, band);
  }
  const [km, band] = [...bands.entries()].sort((a, b) => b[1].length - a[1].length)[0] ?? [null, []];
  band.sort((a, b) => pace(a.run) - pace(b.run));
  const cutoff = band.length ? pace(band[Math.ceil(band.length / 3) - 1].run) : 0;
  const recovery = ([
    ['hrv', 'average_hrv'], ['duration', 'total_sleep_duration'], ['low', 'lowest_heart_rate'],
  ] as const).map(([key, field]) => ({
    key, ...compare(band.flatMap(({ run, night }) => {
      const value = positive(night, field);
      return value == null ? [] : [{ group: pace(run) <= cutoff, value }];
    })),
  }));
  return {
    evening: journal.runs ? compare(evening) : null,
    longWalk: journal.walks ? compare(longWalk) : null,
    nextPace: journal.runs && journal.strength && journal.apple && !report.issues.workout ? compare(nextPace) : null,
    tough: journal.runs ? compare(tough) : null,
    km, recovery,
  };
}
