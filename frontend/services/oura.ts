import { AuthRequest } from 'expo-auth-session';
import { randomUUID } from 'expo-crypto';
import { openAuthSessionAsync } from 'expo-web-browser';
import { getStoredUser, getToken } from './auth';
import { API_BASE_URL } from './config';
import type { HealthWindow, JournalReader, Reading } from './journalHealth';
import { clearOura, loadGrant, revision, saveGrant, type OuraGrant } from './ouraStorage';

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

async function exchange(account: number, version: number, clientId: string, body: Exchange) {
  const result = await broker(account, 'token', body);
  if (!result?.access_token || !result.refresh_token || !Number.isSafeInteger(result.expires_in)
      || result.expires_in <= 0) throw new OuraError('retry');
  const grant: OuraGrant = {
    access: result.access_token, refresh: result.refresh_token,
    expires: Date.now() + result.expires_in * 1000, clientId,
  };
  await saveGrant(account, version, grant, body.grant_type === 'authorization_code');
  return grant;
}

async function connect(account: number) {
  const version = revision(account);
  const config = await ouraConfig(account);
  const auth = new AuthRequest({
    ...config, scopes: ['daily'], usePKCE: true, state: randomUUID(),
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
  await exchange(account, version, config.clientId, {
    grant_type: 'authorization_code', code: response.params.code, code_verifier: auth.codeVerifier,
  });
  return true;
}

function dayString(d: Date) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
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

// One instance per signed-in journal. Oura refresh tokens are single-use, so
// foreground refresh and navigation must share an in-flight renewal.
export function ouraReader(account: number): JournalReader<'ouraScores'> {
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
      });
    })().finally(() => {
      if (renewingVersion === version) renewal = undefined;
    });
    return renewal;
  }
  return {
    providerId: 'oura', providerName: provider, available: () => true,
    requestAccess: () => connect(account),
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
    async read(window) {
      const version = revision(account);
      const { clientId } = await ouraConfig(account);
      const saved = await loadGrant(account);
      if (!saved || saved.clientId !== clientId || version !== revision(account)) throw new OuraError('reconnect');
      const due = saved.expires <= Date.now() + 60000;
      const grant = due ? await renew(saved, version) : saved;
      if (revision(account) !== version) return null;
      try {
        const reading = await readDay(window, grant.access);
        return version === revision(account) ? reading : null;
      } catch (error) {
        if (due || !(error instanceof OuraError) || error.reason !== 'reconnect') throw error;
        const fresh = await renew(grant, version);
        if (revision(account) !== version) return null;
        const reading = await readDay(window, fresh.access);
        return version === revision(account) ? reading : null;
      }
    },
  };
}
