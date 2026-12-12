import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import ts from 'typescript';
import { journalWindow, selectedReader } from '../services/journalHealth.ts';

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
      return Response.json({ access_token: 'ring-access', refresh_token: 'ring-refresh', expires_in: 3600 });
    }
    assert.equal(parsed.origin, 'https://api.ouraring.com');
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
    './config': { API_BASE_URL: origin }, './auth': auth, './ouraStorage': storage,
    'expo-crypto': { randomUUID: () => 'phone-state' },
    'expo-auth-session': { AuthRequest: class {
      constructor(options) {
        assert.deepEqual(options, { state: 'phone-state', usePKCE: true, scopes: ['daily'],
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
