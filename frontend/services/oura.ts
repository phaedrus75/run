import { AuthRequest } from 'expo-auth-session';
import { randomUUID } from 'expo-crypto';
import { openAuthSessionAsync } from 'expo-web-browser';
import { getStoredUser, getToken } from './auth';
import { API_BASE_URL } from './config';
import type { HealthWindow, JournalReader, Reading } from './journalHealth';
import { clearOura, loadGrant, revision, saveGrant, type OuraGrant } from './ouraStorage';
import {
  collections, collectionKeys, dayString, extraScopes, objectAt, shiftDay,
  type Collection, type OuraScope, type Report, type Row,
} from './ouraAnalysis';

const RETURN_URI = 'com.phaedrus75.runzen://oura/callback';
const AUTHORIZE = 'https://cloud.ouraring.com/oauth/authorize';
const API = 'https://api.ouraring.com/v2/usercollection';
const provider = 'Oura';

export class OuraError extends Error {
  constructor(public readonly reason: 'reconnect' | 'paused' | 'retry' | 'limited' | 'permission') {
    super(reason);
  }
}

async function request(url: string, options: RequestInit) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (options.signal?.aborted) throw new OuraError('retry');
  options.signal?.addEventListener('abort', abort);
  const timeout = setTimeout(() => controller.abort(), 12000);
  try {
    const response = await fetch(url, { ...options, signal: controller.signal, cache: 'no-store' });
    if (response.status === 429) throw new OuraError('limited');
    return response;
  } catch (error) {
    if (error instanceof OuraError) throw error;
    throw new OuraError('retry');
  } finally {
    clearTimeout(timeout);
    options.signal?.removeEventListener('abort', abort);
  }
}

// Only OAuth operations go to ZenRun. Never send score responses through apiFetch.
async function broker(account: number, operation: 'config' | 'token' | 'revoke', body?: object) {
  const [user, token] = await Promise.all([getStoredUser(), getToken()]);
  if (!token || user?.id !== account) throw new OuraError('retry');
  const response = await request(`${API_BASE_URL}/me/oura/${operation}`, {
    method: body ? 'POST' : 'GET',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
    body: body && JSON.stringify(body),
  });
  if (response.status === 403) throw new OuraError('reconnect');
  if (response.status === 404) throw new OuraError('paused');
  if (!response.ok) throw new OuraError('retry');
  return response.status === 204 ? null : response.json();
}

export async function ouraConfig(account: number): Promise<{ clientId: string; redirectUri: string }> {
  const config = await broker(account, 'config');
  if (!config?.enabled || !config.client_id || config.redirect_uri !== `${API_BASE_URL}/oura/callback`) {
    throw new OuraError('paused');
  }
  return { clientId: config.client_id, redirectUri: config.redirect_uri };
}

type Exchange =
  | { grant_type: 'authorization_code'; code: string; code_verifier: string }
  | { grant_type: 'refresh_token'; refresh_token: string };

async function exchange(account: number, version: number, clientId: string, body: Exchange, allowed: OuraScope[]) {
  const result = await broker(account, 'token', body);
  if (!result?.access_token || !result.refresh_token || !Number.isSafeInteger(result.expires_in)
      || result.expires_in <= 0) throw new OuraError('retry');
  // Apply both the local selection and Oura's response. A renewal can narrow
  // permissions but cannot silently opt an existing connection into more data.
  const scopes = allowed.filter(s => result.scopes == null ||
    (Array.isArray(result.scopes) && result.scopes.includes(s)));
  if (!scopes.includes('daily')) throw new OuraError('permission');
  const grant: OuraGrant = {
    access: result.access_token, refresh: result.refresh_token,
    expires: Date.now() + result.expires_in * 1000, clientId, scopes,
  };
  await saveGrant(account, version, grant, body.grant_type === 'authorization_code');
  return grant;
}

async function connect(account: number, selected: OuraScope[] = []) {
  const version = revision(account);
  const config = await ouraConfig(account);
  const scopes: OuraScope[] = ['daily', ...extraScopes.map(([scope]) => scope).filter(s => selected.includes(s))];
  const auth = new AuthRequest({
    ...config, scopes, usePKCE: true, state: randomUUID(),
  });
  const url = await auth.makeAuthUrlAsync({ authorizationEndpoint: AUTHORIZE });
  const result = await openAuthSessionAsync(url, RETURN_URI, { preferEphemeralSession: true });
  if (result.type !== 'success') return false;
  if (!result.url.startsWith(RETURN_URI + '?') || revision(account) !== version) {
    throw new OuraError('retry');
  }
  // AuthRequest checks the returned state before we use the short-lived code.
  const response = auth.parseReturnUrl(result.url);
  if (response.type === 'error' && response.error?.code === 'access_denied') return false;
  if (response.type !== 'success' || !response.params.code || !auth.codeVerifier) {
    throw new OuraError('retry');
  }
  const returned = response.params.scope?.split(/\s+/);
  const accepted = returned ? scopes.filter(s => returned.includes(s)) : scopes;
  if (!accepted.includes('daily')) throw new OuraError('permission');
  await exchange(account, version, config.clientId, {
    grant_type: 'authorization_code', code: response.params.code, code_verifier: auth.codeVerifier,
  }, accepted);
  return true;
}

async function score(kind: 'readiness' | 'sleep' | 'activity', access: string, day: string, end: string) {
  const response = await request(`${API}/daily_${kind}?start_date=${day}&end_date=${end}&fields=day,score`, {
    headers: { Authorization: `Bearer ${access}`, 'User-Agent': 'ZenRun/1.7', 'Cache-Control': 'no-store' },
  });
  if (response.status === 401) throw new OuraError('reconnect');
  if (response.status === 403) throw new OuraError('permission');
  if (!response.ok) throw new OuraError('retry');
  const data = (await response.json())?.data;
  if (!Array.isArray(data)) throw new OuraError('retry');
  const value = data.find(row => row?.day === day)?.score;
  return Number.isInteger(value) && value >= 0 && value <= 100 ? value as number : null;
}

async function readDay(window: HealthWindow, access: string): Promise<Reading<'ouraScores'> | null> {
  const day = dayString(window.startDate);
  const next = new Date(window.startDate);
  next.setDate(next.getDate() + 1);
  const end = dayString(next);
  const [readiness, sleep, activity] = await Promise.all([
    score('readiness', access, day, end), score('sleep', access, day, end), score('activity', access, day, end),
  ]);
  if (readiness == null && sleep == null && activity == null) return null;
  return { window, latest: window.startDate, source: provider, value: { readiness, sleep, activity } };
}

// Keep dense samples and free-text notes out of multi-month reports.
const fields: Partial<Record<Collection, string>> = {
  sleep: 'day,type,bedtime_start,bedtime_end,total_sleep_duration,deep_sleep_duration,rem_sleep_duration,light_sleep_duration,awake_time,efficiency,latency,time_in_bed,average_hrv,average_heart_rate,lowest_heart_rate,average_breath,restless_periods,sleep_phase_5_min,sleep_score_delta,readiness_score_delta,low_battery_alert',
  daily_activity: 'day,score,contributors,steps,active_calories,total_calories,high_activity_time,medium_activity_time,low_activity_time,sedentary_time,non_wear_time,resting_time,inactivity_alerts,target_calories,equivalent_walking_distance,target_meters,meters_to_target,high_activity_met_minutes,medium_activity_met_minutes,low_activity_met_minutes,sedentary_met_minutes',
  enhanced_tag: 'start_day,end_day,start_time,end_time,tag_type_code,custom_name',
  tag: 'day,tags,timestamp',
  session: 'day,start_datetime,end_datetime,type,mood',
  workout: 'day,start_datetime,end_datetime,activity,calories,distance,intensity,source,label',
  rest_mode_period: 'start_day,end_day,start_time,end_time',
  ring_configuration: 'hardware_type,design,color,firmware_version,size,set_up_at',
};

const historyFields = {
  daily_readiness: 'day,score',
  sleep: 'day,type,bedtime_start,bedtime_end,total_sleep_duration,average_hrv,lowest_heart_rate',
  daily_activity: 'day,high_activity_time',
  daily_stress: 'day,stress_high',
  daily_cardiovascular_age: 'day,vascular_age,pulse_wave_velocity',
  vO2_max: 'day,vo2_max',
  workout: 'day,activity,start_datetime,end_datetime',
} satisfies Partial<Record<Collection, string>>;

function sampleFields(scopes: OuraScope[]): Partial<Record<Collection, string>> {
  const pulse = scopes.includes('heartrate');
  return {
    sleep: 'day,type,total_sleep_duration,bedtime_start,movement_30_sec,sleep_phase_30_sec' + (pulse ? ',heart_rate,hrv' : ''),
    daily_activity: 'day,timestamp,class_5_min,met',
    session: 'day,type,start_datetime,end_datetime,motion_count' + (pulse ? ',heart_rate,heart_rate_variability' : ''),
    heartrate: 'timestamp,bpm,source',
    ring_battery_level: 'timestamp,level,charging,in_charger',
  };
}

export type Period = 7 | 30 | 90;
export type ReportPeriod = Period | 'samples' | 'history';
export type OuraReader = JournalReader<'ouraScores'> & {
  authorize: (scopes: OuraScope[]) => Promise<boolean>;
  report: (day: string, period: ReportPeriod, signal: AbortSignal) => Promise<Report | null>;
};

async function readCollection(key: Collection, day: string, first: string, selection: string | undefined,
  access: string, signal: AbortSignal, current: () => boolean) {
  const next = shiftDay(day, 1);
  const params = new URLSearchParams();
  const timeSeries = key === 'heartrate' || key === 'ring_battery_level';
  if (timeSeries) {
    params.set('start_datetime', new Date(`${day}T00:00:00`).toISOString());
    params.set('end_datetime', new Date(`${next}T00:00:00`).toISOString());
  } else if (key !== 'ring_configuration') {
    params.set('start_date', first);
    params.set('end_date', next);
  }
  if (selection) params.set('fields', selection);
  const rows: Row[] = [];
  const ids = new Set<string>();
  const cursors = new Set<string>();
  for (;;) {
    if (signal.aborted || !current()) throw new OuraError('retry');
    const response = await request(`${API}/${key}?${params}`, {
      signal, headers: { Authorization: `Bearer ${access}`, 'User-Agent': 'ZenRun/1.7', 'Cache-Control': 'no-store' },
    });
    if (response.status === 401) throw new OuraError('reconnect');
    if (response.status === 403) throw new OuraError('permission');
    if (!response.ok) throw new OuraError('retry');
    const page = await response.json();
    if (!Array.isArray(page?.data)) throw new OuraError('retry');
    for (const record of page.data) {
      const row = objectAt(record);
      if (!row || row.type === 'deleted') continue;
      if (typeof row.id === 'string') {
        if (ids.has(row.id)) continue;
        ids.add(row.id);
      }
      if (timeSeries) {
        if (typeof row.timestamp !== 'string' || dayString(new Date(row.timestamp)) !== day) continue;
      } else if (typeof row.day === 'string' && (row.day > day || row.day < first)) continue;
      if (typeof row.start_day === 'string' && row.start_day > day) continue;
      rows.push(row);
    }
    const cursor = page.next_token;
    if (!cursor) return rows;
    if (typeof cursor !== 'string' || cursors.has(cursor) || cursors.size >= 50) throw new OuraError('retry');
    cursors.add(cursor);
    params.set('next_token', cursor);
  }
}

const core = new Set<Collection>(['daily_readiness', 'daily_sleep', 'daily_activity', 'sleep']);

async function readReport(grant: OuraGrant, day: string, period: ReportPeriod,
  signal: AbortSignal, current: () => boolean): Promise<Report> {
  const scopes = grant.scopes ?? ['daily'];
  const report: Report = { scopes, rows: {}, issues: {} };
  // Insights reuse the same 180 days plus 30 earlier days for personal baselines.
  const first = shiftDay(day, period === 'samples' ? 0 : period === 'history' ? -209 : 1 - period * 2);
  const selection: Partial<Record<Collection, string>> = period === 'samples' ? sampleFields(scopes)
    : period === 'history' ? historyFields
    : scopes.includes('tag') ? { ...fields, rest_mode_period: `${fields.rest_mode_period},episodes` } : fields;
  const queue = collectionKeys.filter(key => scopes.includes(collections[key][0]) &&
    (typeof period === 'number' ? key !== 'heartrate' && key !== 'ring_battery_level' : !!selection[key]));
  let stopped = false;
  async function worker() {
    while (!stopped && !signal.aborted && current()) {
      const key = queue.shift();
      if (!key) return;
      try {
        report.rows[key] = await readCollection(key, day, first, selection[key], grant.access, signal, () => current() && !stopped);
      } catch (error) {
        let reason = error instanceof OuraError ? error.reason : 'retry';
        // Oura answers 401, not 403, for collections outside the granted scopes,
        // and daily_resilience needs a scope Oura does not document.
        if (reason === 'reconnect' && !core.has(key)) reason = 'permission';
        if (reason === 'reconnect') { stopped = true; throw error; }
        if (reason === 'limited') {
          stopped = true;
          for (const waiting of queue) report.issues[waiting] = 'limited';
        }
        report.issues[key] = reason === 'permission' || reason === 'limited' ? reason : 'failed';
      }
    }
  }
  await Promise.all([worker(), worker(), worker()]);
  return report;
}

// One instance per signed-in journal. Oura refresh tokens are single-use, so
// foreground refresh and navigation must share an in-flight renewal.
export function ouraReader(account: number): OuraReader {
  let renewal: Promise<OuraGrant> | undefined;
  let renewingVersion: number | undefined;
  async function renew(grant: OuraGrant, version: number) {
    if (revision(account) !== version) throw new OuraError('reconnect');
    if (renewal && renewingVersion === version) return renewal;
    renewingVersion = version;
    renewal = (async () => {
      const current = await loadGrant(account);
      if (!current || version !== revision(account)) throw new OuraError('reconnect');
      if (current.refresh !== grant.refresh) return current;
      return exchange(account, version, current.clientId, {
        grant_type: 'refresh_token', refresh_token: current.refresh,
      }, current.scopes ?? ['daily']);
    })().finally(() => {
      if (renewingVersion === version) renewal = undefined;
    });
    return renewal;
  }
  async function withGrant<T>(read: (grant: OuraGrant, current: () => boolean) => Promise<T>, signal?: AbortSignal) {
    const version = revision(account);
    const current = () => !signal?.aborted && version === revision(account);
    const { clientId } = await ouraConfig(account);
    const saved = await loadGrant(account);
    if (!current()) return null;
    if (!saved || saved.clientId !== clientId) throw new OuraError('reconnect');
    const due = saved.expires <= Date.now() + 60000;
    const grant = due ? await renew(saved, version) : saved;
    if (!current()) return null;
    try {
      const data = await read(grant, current);
      return current() ? data : null;
    } catch (error) {
      if (!current()) return null;
      if (due || !(error instanceof OuraError) || error.reason !== 'reconnect') throw error;
      const fresh = await renew(grant, version);
      if (!current()) return null;
      const data = await read(fresh, current);
      return current() ? data : null;
    }
  }
  return {
    providerId: 'oura', providerName: provider, available: () => true,
    requestAccess: () => connect(account),
    authorize: scopes => connect(account, scopes),
    report: (day, period, signal) =>
      withGrant((grant, current) => readReport(grant, day, period, signal, current), signal),
    async disconnect() {
      // Clear locally without waiting for an offline or stalled renewal.
      const rotating = !!renewal;
      const grant = await loadGrant(account).catch(() => null);
      await clearOura(account);
      if (!grant) return false;
      try {
        await broker(account, 'revoke', { access_token: grant.access });
        return !rotating;
      } catch {
        return false;
      }
    },
    read: window => withGrant(grant => readDay(window, grant.access)),
  };
}
