import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { compileFunction } from 'node:vm';
import ts from 'typescript';
import {
  journalPreferenceKey, journalWindow, latestHeartReading, reviewAnchor, runStart, selectedReader,
  sleepSummary, stepSummary, strengthSummary, weightSummary,
} from '../services/journalHealth.ts';

process.env.TZ = 'Europe/London';
const date = time => new Date(`2026-12-${time}:00`);
const watch = 'Apple Watch';
const oura = 'Oura';
const week = journalWindow('steps', date('12T10:00'));

// Load the production adapter without starting React Native or the importer.
// Any access to backend services during a journal read fails the test.
function iosReaders(healthKit) {
  const file = new URL('../services/appleHealth.ios.ts', import.meta.url);
  const { outputText } = ts.transpileModule(readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const exports = {};
  const modules = {
    'react-native': { Platform: { OS: 'ios' } },
    '@kingstinct/react-native-healthkit': healthKit,
    './journalHealth': { latestHeartReading, sleepSummary, stepSummary, strengthSummary, weightSummary },
    './walkLocationTracker': {},
    './workoutMetrics': {},
    './agentImport': {},
    './api': new Proxy({}, { get() { assert.fail('A journal read accessed the API'); } }),
  };
  compileFunction(outputText, ['require', 'exports'])(name => {
    assert.ok(Object.hasOwn(modules, name), `Unexpected dependency: ${name}`);
    return modules[name];
  }, exports);
  return exports.appleJournalReaders;
}

test('iOS asks for one read permission per switch and never asks again while refreshing', async () => {
  const requests = [];
  const workouts = { traditionalStrengthTraining: 50, functionalStrengthTraining: 20, running: 37 };
  const sleep = { inBed: 0, asleepUnspecified: 1, awake: 2, asleepCore: 3, asleepDeep: 4, asleepREM: 5 };
  const startDate = date('12T01:00');
  const endDate = date('12T06:00');
  const readers = iosReaders({
    isHealthDataAvailable: () => true,
    WorkoutTypeIdentifier: 'HKWorkoutTypeIdentifier',
    WorkoutActivityType: workouts,
    CategoryValueSleepAnalysis: sleep,
    requestAuthorization: async options => { requests.push(options); return true; },
    queryCategorySamples: async () => [
      { value: sleep.inBed, startDate: date('11T22:00'), endDate },
      { value: sleep.awake, startDate: date('12T00:00'), endDate: startDate },
      { value: sleep.asleepREM, startDate, endDate, sourceRevision: { productType: 'Watch7,1' } },
      { value: sleep.asleepUnspecified, startDate, endDate, device: { name: oura } },
    ],
    queryStatisticsCollectionForQuantity: async (id, stats, anchor, interval, options) => {
      assert.equal(id, 'HKQuantityTypeIdentifierStepCount');
      assert.deepEqual(stats, ['cumulativeSum']);
      assert.equal(anchor, week.startDate);
      assert.deepEqual(interval, { day: 1 });
      assert.deepEqual(options.filter.date, { ...week, strictEndDate: true });
      return [{ startDate: anchor, sumQuantity: { quantity: 3141 }, sources: [{ name: watch }, { name: 'iPhone' }] }];
    },
    queryWorkoutSamples: async () => Object.values(workouts).map(workoutActivityType => ({
      startDate, endDate, uuid: String(workoutActivityType), workoutActivityType,
    })),
    queryQuantitySamples: async (id, options) => {
      assert.equal(id, 'HKQuantityTypeIdentifierBodyMass');
      assert.equal(options.unit, 'lb');
      return [{ startDate: week.startDate, quantity: 160 }, { startDate, quantity: 159.5 }];
    },
  });
  assert.equal(requests.length, 0);
  for (const [metric, id] of Object.entries({
    sleep: 'HKCategoryTypeIdentifierSleepAnalysis', steps: 'HKQuantityTypeIdentifierStepCount',
    strength: 'HKWorkoutTypeIdentifier', weight: 'HKQuantityTypeIdentifierBodyMass',
  })) {
    assert.equal(readers[metric].available(), true);
    await readers[metric].requestAccess();
    assert.deepEqual(requests.at(-1), { toRead: [id], toShare: [] });
  }
  const night = journalWindow('sleep', date('12T07:00'));
  assert.equal((await readers.sleep.read(night)).value, 300);
  assert.equal((await readers.sleep.read(night)).source, 'Multiple sources');
  assert.deepEqual((await readers.sleep.read(night)).sources, [watch, oura]);
  assert.equal((await readers.steps.read(week)).value[0].steps, 3141);
  assert.equal((await readers.steps.read(week)).value[0].source, 'Apple Watch, iPhone');
  assert.equal((await readers.strength.read(week)).value, 2);
  assert.equal((await readers.weight.read(week)).value, -0.5);
  assert.equal(requests.length, 4);
});

test('resting pulse and HRV request separate read-only scopes and keep only the last completed sample', async () => {
  const requests = [];
  const queries = [];
  const morning = date('12T07:30');
  const readers = iosReaders({
    WorkoutActivityType: { running: 37 },
    requestAuthorization: async options => { requests.push(options); return true; },
    queryQuantitySamples: async (id, options) => {
      queries.push([id, options.unit]);
      assert.equal(+options.filter.date.endDate, +morning);
      assert.equal(+options.filter.date.startDate, +date('12T00:00'));
      const sample = (startDate, endDate, quantity) => ({ startDate, endDate, quantity, device: { name: watch } });
      return [
        sample(date('11T22:00'), date('11T22:01'), 88),
        sample(date('12T07:25'), date('12T07:26'), 58.8),
        sample(date('12T07:00'), date('12T07:01'), 70),
        sample(date('12T07:27'), date('12T07:28'), NaN),
        sample(date('12T07:29'), date('12T07:31'), 120),
      ];
    },
  });
  for (const [metric, identifier, unit] of [
    ['restingHeartRate', 'HKQuantityTypeIdentifierRestingHeartRate', 'count/min'],
    ['hrv', 'HKQuantityTypeIdentifierHeartRateVariabilitySDNN', 'ms'],
  ]) {
    assert.equal(selectedReader(readers, { sleep: 'apple_health' }, metric), undefined);
    await readers[metric].requestAccess();
    assert.deepEqual(requests.at(-1), { toRead: [identifier], toShare: [] });
    const result = await readers[metric].read(journalWindow(metric, morning));
    assert.deepEqual(queries.at(-1), [identifier, unit]);
    assert.equal(result.value, 59);
    assert.equal(result.source, watch);
    assert.equal(+result.latest, +date('12T07:26'));
  }
  assert.equal(requests.length, 2);
  assert.equal(latestHeartReading(journalWindow('hrv', morning), []), null);
});

test('review uses the chosen local day across daylight saving and refreshes today at the current time', () => {
  const today = +new Date('2026-03-30T00:00:00');
  const sunday = +new Date('2026-03-29T00:00:00');
  const end = reviewAnchor(sunday, today);
  assert.equal(end, today - 1);
  assert.equal(reviewAnchor(today, today), undefined);
  assert.equal(reviewAnchor(today + 86400000, today), undefined);
  assert.equal(+journalWindow('ouraScores', new Date(end)).startDate, sunday);
  assert.equal(+journalWindow('restingHeartRate', new Date(end)).startDate, sunday);
  assert.equal(journalWindow('sleep', new Date(end)).endDate.getHours(), 12);
  assert.equal(journalWindow('steps', new Date(end)).startDate.getDay(), 1);
});

test('consent is scoped to an account, metric and provider; no automatic fallback', () => {
  const apple = { providerId: 'apple_health' };
  const direct = { providerId: 'ring' };
  const readers = { sleep: apple, steps: apple };
  const prefs = new Map([[journalPreferenceKey(1), { sleep: 'apple_health' }]]);
  const choices = prefs.get(journalPreferenceKey(1));
  assert.equal(selectedReader(readers, choices, 'sleep'), apple);
  assert.equal(selectedReader(readers, choices, 'steps'), undefined);
  assert.equal(selectedReader(readers, prefs.get(journalPreferenceKey(2)), 'sleep'), undefined);
  assert.equal(selectedReader({ sleep: direct }, choices, 'sleep'), undefined);
  assert.equal(selectedReader({ sleep: direct }, { sleep: 'ring' }, 'sleep'), direct);
  assert.equal(selectedReader({}, choices, 'sleep'), undefined);
  assert.equal(selectedReader(readers, {}, 'sleep'), undefined);
});

test('run sleep uses recording time, or timed finish minus duration, never a date alone', () => {
  const run = { completed_at: '2026-12-12T07:30:00', duration_seconds: 1800 };
  assert.equal(runStart(run), +date('12T07:00'));
  assert.equal(runStart({ ...run, started_at: '2026-12-12T06:50:00Z' }), +date('12T06:50'));
  assert.equal(runStart({ ...run, completed_at: '2026-12-12' }), null);
  assert.equal(runStart({ ...run, source: 'manual' }), null);
  assert.equal(runStart({ ended_at: '2026-12-12T00:15:00Z', duration_seconds: 1800 }), +date('11T23:45'));
  assert.equal(runStart({ ended_at: null, started_at: null, duration_seconds: 3600 }), null);
});

test('Watch stages and overlapping Oura sleep count once and stop at run start', () => {
  const nights = [
    { date: date('12T01:00'), end: date('12T06:00'), source: watch },
    { date: date('11T22:00'), end: date('12T06:00'), source: oura },
    { date: date('11T22:00'), end: date('12T01:00'), source: watch },
    { date: date('12T14:00'), end: date('12T15:00'), source: oura },
  ];
  const normal = sleepSummary(journalWindow('sleep', date('12T16:00')), nights);
  assert.equal(normal.value, 480);
  assert.equal(normal.source, 'Multiple sources');
  assert.deepEqual(new Set(normal.sources), new Set([watch, oura]));
  assert.equal(normal.latest.getTime(), +date('12T06:00'));
  const early = journalWindow('sleep', date('12T05:00'));
  assert.equal(sleepSummary(early, nights).value, 420);
  assert.equal(sleepSummary(early, [
    { date: date('11T17:00'), end: date('11T19:00'), source: watch },
    { date: date('11T21:00'), end: date('11T22:00'), source: watch },
  ]).value, 120);
});

test('the clock change uses local calendar boundaries and actual elapsed sleep', () => {
  const run = new Date('2026-03-29T08:00:00+01:00');
  const sleep = journalWindow('sleep', run);
  assert.equal(sleep.startDate.getHours(), 18);
  assert.equal(sleepSummary(sleep, [{
    date: new Date('2026-03-28T22:00:00Z'), end: new Date('2026-03-29T06:00:00+01:00'), source: watch,
  }]).value, 420);
  const days = stepSummary(journalWindow('steps', run), [{ date: run, source: watch, steps: 55 }]).value;
  assert.equal(days[0].date.getDay(), 1);
  assert.ok(days.every(d => d.date.getHours() === 0));
  assert.equal(days[6].steps, 55);
  assert.equal(journalWindow('strength', new Date('2026-03-30T01:00:00+01:00')).startDate.toISOString(),
    '2026-03-29T23:00:00.000Z');
});

test('daily Health totals retain real zeroes, missing days and a partial today', () => {
  const totals = [
    { date: date('07T00:00'), source: watch, steps: 0 },
    { date: date('12T00:00'), source: oura, steps: 1234 },
    { date: date('13T00:00'), source: oura, steps: 456 },
  ];
  const result = stepSummary(week, totals);
  assert.deepEqual(result.value.map(d => d.steps), [0, null, null, null, null, 1234, null]);
  assert.equal(result.value[5].today, true);
  assert.equal(result.value[5].source, oura);
  assert.equal(result.value[0].source, watch);
  assert.equal(result.source, 'Multiple sources');
});

test('strength counts completed sessions in this week, once per UUID', () => {
  const gym = { uuid: 'a', date: date('08T12:00'), end: date('08T13:00'), source: watch };
  const result = strengthSummary(week, [
    gym, gym, { ...gym, uuid: 'b' },
    { ...gym, uuid: 'c', date: date('06T13:00') },
    { ...gym, uuid: 'd', end: date('12T11:00') },
  ]);
  assert.equal(result.value, 2);
  assert.deepEqual(result.strengthDays, [+date('08T00:00')]);
});

test('weight trend requires two local dates, using the last sample on each day', () => {
  const first = { date: date('08T07:00'), source: 'Scale', lbs: 181 };
  const later = { ...first, date: date('08T08:00'), lbs: 180 };
  assert.equal(weightSummary(week, [later, first]).value, null);
  const last = { ...first, date: date('12T07:00'), lbs: 179.64 };
  assert.equal(weightSummary(week, [last, later, first]).value, -0.4);
  assert.equal(weightSummary(week, [first, { ...last, lbs: 181 }]).value, 0);
});

test('no samples never implies a measurement', () => {
  for (const summarize of [weightSummary, stepSummary, strengthSummary, sleepSummary]) {
    assert.equal(summarize(week, []), null);
  }
});
