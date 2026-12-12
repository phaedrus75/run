import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import ts from 'typescript';
import { journalTimestamp, journalWindow, selectedReader, runStart } from '../services/journalHealth.ts';
import * as analysis from '../services/ouraAnalysis.ts';

process.env.TZ = 'America/Los_Angeles';
const window = journalWindow('ouraScores', new Date('2026-03-09T05:00:00Z'));
const origin = 'https://zenrun.invalid';
const callback = 'com.phaedrus75.runzen://oura/callback';

function compile(name) {
  const { outputText } = ts.transpileModule(
    readFileSync(new URL(`../services/${name}.ts`, import.meta.url), 'utf8'),
    { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } },
  );
  const run = compileFunction(outputText, ['require', 'exports', 'fetch']);
  return (modules, fetch) => {
    const exports = {};
    run(key => {
      assert.ok(Object.hasOwn(modules, key), `unexpected import: ${key}`);
      return modules[key];
    }, exports, fetch);
    return exports;
  };
}

const loadStorage = compile('ouraStorage');
const loadReader = compile('oura');
const loadAuth = compile('auth');
const loadInsights = compile('ouraInsights');
const insights = (api = {}) => loadInsights({
  './api': api, './journalHealth': { journalTimestamp, runStart }, './ouraAnalysis': analysis,
});

function fixture(overrides = {}) {
  const entries = new Map();
  const requests = [];
  const prefs = new Map([
    ['@zenrun_token', 'app-login'], ['@zenrun_user', '{"id":4}'],
    ['@zenrun/journal-health/v1/4', '{"ouraScores":"oura","steps":"apple_health"}'],
  ]);
  const storage = loadStorage({
    'expo-secure-store': {
      WHEN_UNLOCKED_THIS_DEVICE_ONLY: 42,
      getItemAsync: async key => entries.get(key) ?? null,
      setItemAsync: async (key, value, options) => {
        assert.equal(options.keychainAccessible, 42);
        entries.set(key, value);
      },
      deleteItemAsync: async key => entries.delete(key),
    },
  });
  const auth = loadAuth({
    'react-native': { Platform: { OS: 'ios' } },
    '@react-native-async-storage/async-storage': { default: {
      getItem: async key => prefs.get(key), removeItem: async key => prefs.delete(key),
      setItem: async (key, value) => prefs.set(key, value),
    } },
    './config': { API_BASE_URL: origin }, './ouraStorage': storage,
    './journalHealth': { journalPreferenceKey: id => `@zenrun/journal-health/v1/${id}` },
  });
  const fetch = async (url, options) => {
    const parsed = new URL(url);
    const path = parsed.pathname;
    const body = options.body && JSON.parse(options.body);
    const authorization = options.headers.Authorization;
    requests.push({ url, path, body, authorization });
    if (parsed.origin === origin) {
      assert.equal(authorization, 'Bearer app-login');
      if (path === '/me/oura/config') return Response.json({
        enabled: !overrides.paused, client_id: 'public-id', redirect_uri: origin + '/oura/callback',
      });
      if (path === '/me/oura/revoke') return new Response(null, { status: overrides.revoke ?? 204 });
      assert.equal(path, '/me/oura/token');
      if (body.grant_type === 'refresh_token' && overrides.renew) return overrides.renew();
      return Response.json({ access_token: 'ring-access', refresh_token: 'ring-refresh', expires_in: 3600,
        scopes: overrides.granted });
    }
    assert.equal(parsed.origin, 'https://api.ouraring.com');
    if (overrides.collection) return overrides.collection(path.split('/').at(-1), parsed.searchParams, authorization);
    assert.match(path, /^\/v2\/usercollection\/daily_(sleep|activity|readiness)$/);
    assert.equal(options.headers['User-Agent'], 'ZenRun/1.7');
    assert.equal(parsed.searchParams.get('start_date'), overrides.day ?? '2026-03-08');
    assert.equal(parsed.searchParams.get('end_date'), overrides.next ?? '2026-03-09');
    assert.equal(parsed.searchParams.get('fields'), 'day,score');
    assert.equal(body, undefined);
    if (overrides.score) return overrides.score(path, authorization);
    return Response.json({ data: [
      { day: '2026-03-09', score: 99 },
      { day: '2026-03-08', score: path.endsWith('sleep') ? 0 : path.endsWith('activity') ? null : 85 },
    ] });
  };
  const { ouraReader } = loadReader({
    './ouraAnalysis': analysis,
    './config': { API_BASE_URL: origin }, './auth': auth, './ouraStorage': storage,
    'expo-crypto': { randomUUID: () => 'phone-state' },
    'expo-auth-session': { AuthRequest: class {
      constructor(options) {
        assert.deepEqual(options, { state: 'phone-state', usePKCE: true, scopes: overrides.requested ?? ['daily'],
          clientId: 'public-id', redirectUri: origin + '/oura/callback' });
      }
      async makeAuthUrlAsync({ authorizationEndpoint }) {
        this.codeVerifier = 'x'.repeat(64);
        return authorizationEndpoint;
      }
      parseReturnUrl(url) {
        const params = Object.fromEntries(new URL(url).searchParams);
        return params.state === 'phone-state' ? { type: 'success', params } : { type: 'error' };
      }
    } },
    'expo-web-browser': { openAuthSessionAsync: async (address, uri) => {
      assert.equal(address, 'https://cloud.ouraring.com/oauth/authorize');
      assert.equal(uri, callback);
      return overrides.result ?? { type: 'success', url: callback + '?state=phone-state&code=approved' };
    } },
  }, fetch);
  return { auth, entries, prefs, storage, requests, reader: ouraReader(4), other: ouraReader(5) };
}

test('Oura Center follows pagination, drops repeated IDs and keeps inaccessible collections separate', async () => {
  const seen = [];
  const { reader, requests, entries, prefs } = fixture({
    collection(name, params) {
      seen.push(name);
      if (name === 'ring_configuration') {
        assert.equal(params.has('start_date'), false);
        return Response.json({ data: [] });
      }
      assert.equal(params.get('start_date'), '2026-02-23');
      assert.equal(params.get('end_date'), '2026-03-09');
      if (name === 'daily_stress') return new Response(null, { status: 403 });
      if (name !== 'daily_readiness') return Response.json({ data: [] });
      const row = { id: 'private-id', day: '2026-03-08', score: 85 };
      if (!params.has('next_token')) return Response.json({ data: [row], next_token: 'a+b==' });
      assert.equal(params.get('next_token'), 'a+b==');
      return Response.json({ data: [row, { day: '2026-03-09', score: 99 }, { day: '2026-03-07', score: 77 }] });
    },
  });
  await reader.requestAccess();
  const report = await reader.report('2026-03-08', 7, new AbortController().signal);
  assert.deepEqual(report.issues, { daily_stress: 'permission' });
  assert.deepEqual(report.rows.daily_readiness.map(r => r.score), [85, 77]);
  assert.equal(seen.filter(k => k === 'daily_readiness').length, 2);
  assert.ok(seen.every(key => analysis.collections[key][0] === 'daily'));
  assert.ok(!seen.includes('ring_battery_level'));
  assert.doesNotMatch(JSON.stringify([...entries, ...prefs]), /private-id|2026-03-08/);
  assert.doesNotMatch(JSON.stringify(requests.filter(r => r.url.startsWith(origin))), /private-id|2026-03-08/);
});

test('Oura-only analysis respects partial authorization, selected scopes and clock changes', async () => {
  const names = [];
  const { reader } = fixture({
    requested: ['daily', 'heartrate', 'spo2', 'workout', 'tag'],
    result: { type: 'success', url: `${callback}?state=phone-state&code=approved&scope=daily+heartrate+spo2+tag` },
    granted: ['daily', 'heartrate', 'spo2', 'workout', 'session'],
    collection(name, params) {
      names.push(name);
      if (name === 'heartrate') {
        assert.equal(params.get('start_datetime'), '2026-03-08T08:00:00.000Z');
        assert.equal(params.get('end_datetime'), '2026-03-09T07:00:00.000Z');
        return Response.json({ data: [
          { timestamp: '2026-03-09T06:30:00Z', bpm: 60 }, { timestamp: '2026-03-09T07:00:00Z', bpm: 72 },
        ] });
      }
      return Response.json({ data: [] });
    },
  });
  await reader.authorize(['workout', 'tag', 'heartrate', 'spo2', 'personal']);
  const signal = new AbortController().signal;
  const report = await reader.report('2026-03-08', 30, signal);
  assert.deepEqual(report.scopes, ['daily', 'heartrate', 'spo2']);
  assert.ok(names.includes('daily_spo2'));
  assert.ok(!names.some(n => ['heartrate', 'workout', 'session', 'tag', 'enhanced_tag', 'personal_info'].includes(n)));
  const hourly = await reader.report('2026-03-08', 'samples', signal);
  assert.deepEqual(hourly.rows.heartrate.map(r => r.bpm), [60]);
  assert.deepEqual(hourly.issues, {});
  assert.deepEqual(names.slice(-4).sort(), ['daily_activity', 'heartrate', 'ring_battery_level', 'sleep']);
});

test('dense activity, sleep and meditation stay on demand; tag times and nap changes are part of trends', async () => {
  const queries = new Map();
  const { reader } = fixture({
    requested: ['daily', 'heartrate', 'session', 'tag'],
    collection(name, params) {
      queries.set(name, params);
      return Response.json({ data: [] });
    },
  });
  const day = '2026-10-10';
  const signal = new AbortController().signal;
  await reader.authorize(['session', 'tag', 'heartrate']);
  await reader.report(day, 90, signal);
  const fields = name => queries.get(name).get('fields');
  assert.match(fields('sleep'), /sleep_score_delta,readiness_score_delta/);
  assert.doesNotMatch(fields('sleep'), /30_sec/);
  assert.match(fields('enhanced_tag'), /start_time,end_time/);
  assert.match(fields('tag'), /timestamp/);
  assert.doesNotMatch(fields('enhanced_tag'), /comment/);
  assert.match(fields('rest_mode_period'), /episodes/);
  assert.doesNotMatch(fields('session'), /motion_count/);
  queries.clear();
  await reader.report(day, 'samples', signal);
  assert.equal(queries.get('daily_activity').get('start_date'), day);
  assert.match(fields('daily_activity'), /class_5_min,met/);
  assert.match(fields('session'), /motion_count,heart_rate,heart_rate_variability/);
  assert.match(fields('sleep'), /movement_30_sec,sleep_phase_30_sec,heart_rate,hrv/);
  queries.clear();
  await reader.report(day, 'history', signal);
  assert.deepEqual([...queries.keys()].sort(), ['daily_activity', 'daily_readiness', 'daily_stress', 'sleep']);
  assert.equal(queries.get('sleep').get('start_date'), analysis.shiftDay(day, -209));
  assert.doesNotMatch(fields('sleep'), /30_sec|sleep_phase|,hrv/);
});

test('session access alone does not opt into heart rate samples or tags', async () => {
  const queries = {};
  const { reader } = fixture({
    requested: ['daily', 'session'],
    collection(name, params) {
      queries[name] = params.get('fields');
      return Response.json({ data: [] });
    },
  });
  await reader.authorize(['session']);
  await reader.report('2026-03-08', 'samples', new AbortController().signal);
  assert.match(queries.session, /motion_count/);
  assert.doesNotMatch(queries.session + queries.sleep, /heart_rate|hrv/);
  assert.equal(queries.heartrate, undefined);
  assert.equal(queries.tag, undefined);
});

test('personal baselines exclude the recent window and use adjacent local bedtimes across midnight', () => {
  const end = '2026-04-05';
  const { baselines } = insights();
  const sleep = Array.from({ length: 210 }, (_, i) => ({
    day: analysis.shiftDay(end, -i), type: 'long_sleep', average_hrv: i < 7 ? 65 : 50,
    bedtime_start: i % 2 ? '2026-03-01T23:55:00-08:00' : '2026-03-02T00:05:00-07:00',
  }));
  const vO2_max = [1, 28, 31, 59].map(i => ({ day: sleep[i].day, vo2_max: i < 30 ? 44 : 42 }));
  const report = { rows: { sleep, vO2_max } };
  for (const horizon of [30, 90, 180]) {
    const rows = baselines(report, end, horizon);
    const hrv = rows.find(r => r.key === 'hrv');
    assert.equal(hrv.recent.count, 7);
    assert.equal(hrv.usual.count, horizon);
    assert.equal(hrv.change, 15);
    assert.equal(rows.find(r => r.key === 'bedtime').recent.mean, 10);
    assert.equal(rows.find(r => r.key === 'vo2').change, 2);
    assert.equal(rows.find(r => r.key === 'stress').change, null);
  }
  sleep.splice(2, 1);
  vO2_max.pop();
  const sparse = baselines(report, end, 30);
  assert.equal(sparse.find(r => r.key === 'bedtime').recent.count, 5);
  assert.equal(sparse.find(r => r.key === 'vo2').change, null);
});

test('matches all five observations to the correct night, distance, mood and previous strength day', () => {
  const { activityPatterns } = insights();
  const end = '2026-03-16';
  const sleep = [], workout = [], runs = [], walks = [], strength = [];
  const at = (day, clock) => +new Date(`${day}T${clock}:00`);
  for (let i = 0; i < 45; i++) {
    const day = analysis.shiftDay(end, -i);
    const prior = analysis.shiftDay(day, -1);
    const fast = i < 5;
    sleep.push({
      day, type: 'long_sleep', bedtime_start: `${prior}T23:00:00`, bedtime_end: `${day}T08:00:00`,
      lowest_heart_rate: fast ? 45 : i < 10 ? 65 : 50, average_hrv: fast ? 65 : 45,
      total_sleep_duration: fast ? 28800 : 25200,
    });
    if (i >= 15) continue;
    const start = at(day, i > 0 && i <= 5 ? '18:00' : '10:00');
    const seconds = fast ? 1500 : 1800;
    runs.push({ start, end: start + seconds * 1000, seconds, km: 5, mood: !fast && i < 10 ? 'tough' : 'easy' });
    if (fast) {
      walks.push({ start: at(prior, '13:00'), end: at(prior, '14:00'), seconds: 3600 });
      strength.push(prior);
      workout.push({ activity: 'strength_training', start_datetime: `${prior}T15:00:00`, end_datetime: `${prior}T16:00:00` });
    }
  }
  const journal = { runs, walks, strength: strength.slice(1), apple: strength.slice(1) };
  const report = { rows: { sleep, workout }, issues: {} };
  const patterns = () => activityPatterns(report, journal, end, 30);
  let r = patterns();
  assert.deepEqual(r.evening.group, { count: 5, mean: 28800 });
  assert.equal(r.evening.difference, 3600);
  assert.equal(r.longWalk.difference, 20);
  assert.equal(r.nextPace.group.count, 5);
  assert.equal(r.nextPace.difference, -60);
  assert.equal(r.tough.difference, 100);
  assert.equal(r.km, 5);
  assert.deepEqual(r.recovery.map(p => p.difference), [20, 3600, -12.5]);
  // Sleep still in progress at run start must never describe pre-run recovery.
  sleep[5].bedtime_end = `${sleep[5].day}T19:00:00`;
  runs[1].end = at(sleep[1].day, '23:30');
  walks.pop();
  runs[0].km = 10;
  r = patterns();
  assert.equal(r.tough.difference, null);
  assert.equal(r.evening.difference, null);
  assert.equal(r.longWalk.difference, null);
  assert.equal(r.recovery[0].group.count + r.recovery[0].other.count, 13);
  journal.strength = null;
  assert.equal(patterns().nextPace, null);
});

test('journal reads paginate, deduplicate and isolate failures without posting any readings', async () => {
  const skips = [];
  const { journalHistory } = insights({
    runApi: { getAll: async ({ skip }) => {
      skips.push(skip);
      return Array.from({ length: skip ? 2 : 100 }, (_, i) => ({
        id: skip ? 99 + i : i, completed_at: '2026-03-05T11:00:00Z', duration_seconds: 1800, distance_km: 5,
      }));
    } },
    walkApi: { list: async () => { throw Error('network'); } },
    gymApi: { getAll: async () => [
      { id: 1, completed_at: '2026-03-05T01:00:00' },
      { id: 2, completed_at: '2026-03-10T01:00:00Z' },
    ] },
  });
  const rows = await journalHistory('2026-03-08', undefined, new AbortController().signal);
  assert.deepEqual(skips, [0, 100]);
  assert.equal(rows.runs.length, 101);
  assert.equal(rows.walks, null);
  assert.deepEqual(rows.strength, ['2026-03-04']);
  assert.deepEqual(rows.apple, []);
});

test('night comparisons pair only matched Oura days with the previous day’s steps', () => {
  const end = '2026-12-01';
  const sleep = [], daily_activity = [];
  for (let i = 0; i < 10; i++) {
    const day = analysis.shiftDay(end, -i);
    sleep.push({ day, type: 'long_sleep', average_hrv: i % 2 ? 50 : 30 });
    daily_activity.unshift({ day: analysis.shiftDay(day, -1), steps: i % 2 ? 12000 : 4000 });
  }
  const report = { rows: { sleep, daily_activity } };
  assert.deepEqual(analysis.nightlyComparison(report, end, 30, 'steps', 'hrv'), {
    median: 8000, above: { mean: 50, count: 5 }, below: { mean: 30, count: 5 },
  });
  sleep.pop();
  assert.equal(analysis.nightlyComparison(report, end, 30, 'steps', 'hrv'), null);
});

test('all supported data types require explicit choices, and renewal can narrow them', async () => {
  const requested = ['daily', ...analysis.extraScopes.map(([s]) => s)];
  const { reader, storage } = fixture({
    requested,
    collection: () => Response.json({ data: [] }),
    renew: () => Response.json({ access_token: 'new', refresh_token: 'rotated', expires_in: 3600, scopes: ['daily'] }),
  });
  await reader.authorize(requested);
  const signal = new AbortController().signal;
  const data = await reader.report('2026-03-08', 90, signal);
  const samples = await reader.report('2026-03-08', 'samples', signal);
  assert.deepEqual(Object.keys({ ...data.rows, ...samples.rows }).sort(), [...analysis.collectionKeys].sort());
  const saved = await storage.loadGrant(4);
  await storage.saveGrant(4, storage.revision(4), { ...saved, expires: 1 });
  const refreshed = await reader.report('2026-03-08', 90, signal);
  assert.deepEqual(refreshed.scopes, ['daily']);
  assert.equal(refreshed.rows.workout, undefined);
});

test('reports discard late data, stop on rate limits and handle invalid cursors', async () => {
  const controller = new AbortController();
  let mode = 'abort';
  const { reader } = fixture({ collection() {
    if (mode === 'abort') controller.abort();
    if (mode === 'limit') return new Response(null, { status: 429 });
    return Response.json({ data: [], next_token: 'repeated' });
  } });
  await reader.requestAccess();
  assert.equal(await reader.report('2026-03-08', 7, controller.signal), null);
  mode = 'limit';
  const limited = await reader.report('2026-03-08', 7, new AbortController().signal);
  assert.equal(limited.issues.ring_configuration, 'limited');
  mode = 'cursor';
  const invalid = await reader.report('2026-03-08', 7, new AbortController().signal);
  assert.equal(invalid.issues.sleep, 'failed');
});

test('daily trends skip gaps and only compare periods with enough coverage', () => {
  const end = '2026-03-08';
  const rows = Array.from({ length: 14 }, (_, i) => ({
    day: analysis.shiftDay(end, i - 13), steps: i < 7 ? 1000 : 2000,
  }));
  rows[13].steps = 0;
  const report = { rows: { daily_activity: rows } };
  const result = analysis.trend(report, 'steps', end, 7);
  assert.equal(result.series[6].value, 0);
  assert.equal(result.previous.mean, 1000);
  assert.equal(result.change, 12000 / 7 - 1000);
  rows.splice(0, 4);
  assert.equal(analysis.trend(report, 'steps', end, 7).change, null);
  assert.equal(analysis.dayValue(report, 'activity', end), null);
  assert.equal(analysis.trend(report, 'sleep', end, 90).series.length, 90);
});

test('main sleep excludes naps, oxygen uses the nested average and unknowns do not become zeros', () => {
  const day = '2026-03-08';
  const report = { rows: {
    sleep: [{ day, type: 'late_nap', total_sleep_duration: 3800 }, { day, type: 'long_sleep', total_sleep_duration: 27000 }],
    daily_spo2: [{ day, spo2_percentage: { average: 98.2 } }],
    daily_readiness: [{ day, temperature_deviation: -0.35, score: 101 }],
    rest_mode_period: [{ start_day: '2026-03-06', end_day: null }],
  } };
  assert.equal(analysis.displayMetric('duration', analysis.dayValue(report, 'duration', day)), '7 h 30 min');
  assert.equal(analysis.dayValue(report, 'oxygen', day), 98.2);
  assert.equal(analysis.dayValue(report, 'readiness', day), null);
  assert.equal(analysis.dayValue(report, 'temp', day), -0.35);
  assert.equal(analysis.rowsOn(report, 'rest_mode_period', day).length, 1);
  assert.equal(analysis.dayValue(report, 'hrv', day), null);
});

test('only consented local-day scores reach Home, even at a DST boundary', async () => {
  const { reader, entries, requests, prefs } = fixture();
  assert.equal(selectedReader({ ouraScores: reader }, { sleep: 'apple_health' }, 'ouraScores'), undefined);
  assert.equal(requests.length, 0);
  assert.equal(await reader.requestAccess(), true);
  assert.deepEqual(requests[1].body, { grant_type: 'authorization_code', code: 'approved', code_verifier: 'x'.repeat(64) });
  const result = await reader.read(window);
  assert.deepEqual(result.value, { readiness: 85, sleep: 0, activity: null });
  assert.equal(result.source, 'Oura');
  assert.equal(requests.filter(r => r.authorization === 'Bearer ring-access').length, 3);
  assert.doesNotMatch(JSON.stringify([...prefs]), /ring-|85/);
  assert.doesNotMatch(JSON.stringify([...entries]), /score|readiness/);
  assert.doesNotMatch(JSON.stringify(requests.filter(r => r.url.startsWith(origin))), /readiness|85/);
});

test('an older run or walk uses only scores for its local start date', async () => {
  const { reader } = fixture({ day: '2026-03-07', next: '2026-03-08', score: path => Response.json({ data: [
    { day: '2026-03-08', score: 95 },
    { day: '2026-03-07', score: path.endsWith('readiness') ? 67 : null },
  ] }) });
  await reader.requestAccess();
  const result = await reader.read(journalWindow('ouraScores', new Date('2026-03-07T23:52:00')));
  assert.deepEqual(result.value, { readiness: 67, sleep: null, activity: null });
});

test('missing or invalid scores never produce a made-up total', async () => {
  const { reader } = fixture({ score: () => Response.json({ data: [
    { day: '2026-03-07', score: 92 }, { day: '2026-03-08', score: 101 },
  ] }) });
  await reader.requestAccess();
  assert.equal(await reader.read(window), null);
});

test('cancelled, unrelated, or mismatched callbacks never exchange a code', async () => {
  for (const result of [{ type: 'cancel' }, { type: 'success', url: 'other://callback?code=test' },
    { type: 'success', url: callback + '?state=wrong&code=test' }]) {
    const { reader, requests, entries } = fixture({ result });
    if (result.type === 'cancel') assert.equal(await reader.requestAccess(), false);
    else await assert.rejects(reader.requestAccess(), { reason: 'retry' });
    assert.equal(requests.length, 1);
    assert.equal(entries.size, 0);
  }
});

test('two simultaneous reads rotate a single-use refresh token exactly once', async () => {
  const { reader, storage, requests } = fixture({
    renew: () => Response.json({ access_token: 'fresh', refresh_token: 'rotated', expires_in: 3600 }),
  });
  await storage.saveGrant(4, 0, { access: 'old', refresh: 'once', expires: 1, clientId: 'public-id' });
  await Promise.all([reader.read(window), reader.read(window)]);
  assert.equal(requests.filter(r => r.body?.refresh_token === 'once').length, 1);
  assert.equal(requests.filter(r => r.authorization === 'Bearer fresh').length, 6);
  assert.equal((await storage.loadGrant(4)).refresh, 'rotated');
});

test('account switches and a paused server block reads; logout forgets only Oura', async () => {
  const options = {};
  const { reader, other, auth, entries, requests, prefs } = fixture(options);
  await reader.requestAccess();
  await assert.rejects(other.read(window), { reason: 'retry' });
  options.paused = true;
  await assert.rejects(reader.read(window), { reason: 'paused' });
  assert.ok(requests.every(r => r.url.startsWith(origin)));
  await auth.logout();
  assert.equal(entries.size, 0);
  assert.equal(prefs.get('@zenrun/journal-health/v1/4'), '{"steps":"apple_health"}');
});

test('disconnect removes the local grant even if remote revocation fails', async () => {
  const { reader, entries, requests } = fixture({ revoke: 503 });
  await reader.requestAccess();
  assert.equal(await reader.disconnect(), false);
  assert.equal(entries.size, 0);
  assert.deepEqual(requests.at(-1).body, { access_token: 'ring-access' });
  await assert.rejects(reader.read(window), { reason: 'reconnect' });
});

test('late refresh after disconnect cannot resurrect a grant', async () => {
  const started = Promise.withResolvers();
  const delayed = Promise.withResolvers();
  const { reader, entries, storage } = fixture({ renew() { started.resolve(); return delayed.promise; } });
  await storage.saveGrant(4, 0, { access: 'old', refresh: 'once', expires: 1, clientId: 'public-id' });
  const pending = reader.read(window);
  await started.promise;
  await reader.disconnect();
  delayed.resolve(Response.json({ access_token: 'late', refresh_token: 'late', expires_in: 3600 }));
  await assert.rejects(pending);
  assert.equal(entries.size, 0);
});

test('a 401 from an optional collection is a missing permission, not an expired grant', async () => {
  const { reader, requests } = fixture({
    collection: name => name === 'daily_resilience' ? new Response(null, { status: 401 }) : Response.json({ data: [] }),
  });
  await reader.requestAccess();
  const report = await reader.report('2026-03-08', 7, new AbortController().signal);
  assert.deepEqual(report.issues, { daily_resilience: 'permission' });
  assert.equal(requests.filter(r => r.body?.grant_type === 'refresh_token').length, 0);
});

test('a revoked grant triggers one renewal, while membership and rate errors never do', async () => {
  for (const [status, reason] of [[401, 'reconnect'], [403, 'permission'], [429, 'limited']]) {
    const { reader, requests } = fixture({
      score: () => new Response(null, { status }), renew: () => new Response(null, { status: 403 }),
    });
    await reader.requestAccess();
    await assert.rejects(reader.read(window), { reason });
    assert.equal(requests.filter(r => r.body?.grant_type === 'refresh_token').length, status === 401 ? 1 : 0);
  }
});
