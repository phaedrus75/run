import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { compileFunction } from 'node:vm';
import ts from 'typescript';
import { instant, startOptions } from '../services/agentTime.ts';
import { matchAgentActivity } from '../services/agentImport.ts';

test('a later Apple Health import flags exact and nearby matches before upload', () => {
  const saved = { kind: 'walk', started_at: '2026-12-11T12:00:00Z', distance_km: 4, duration_seconds: 3600 };
  const workout = { kind: 'walk', startedAt: new Date('2026-12-11T07:00:00-05:00'), distanceKm: 4.0001, durationSeconds: 3600 };
  const match = changes => matchAgentActivity({ ...workout, ...changes }, [saved])?.type;
  assert.equal(match({}), 'exact');
  assert.equal(match({ kind: 'run' }), undefined);
  assert.equal(match({ durationSeconds: 3500 }), 'possible');
  assert.equal(match({ startedAt: new Date('2026-12-11T12:15:00Z'), distanceKm: 4.4 }), 'possible');
  assert.equal(match({ startedAt: new Date('2026-12-11T12:15:01Z') }), undefined);
  assert.equal(match({ distanceKm: 4.401 }), undefined);
});

test('missing start time stays missing, including skipped hours and invalid clock readings', () => {
  for (const time of ['', '01:30', '25:00', '12:60']) {
    assert.deepEqual(startOptions('2026-03-29', time, 'Europe/London'), []);
  }
});

test('clock readings use the fixed date and proposal zone, with both offsets for a repeated hour', () => {
  assert.deepEqual(startOptions('2026-11-01', '01:30', 'America/New_York'), [
    '2026-11-01T01:30:00-04:00', '2026-11-01T01:30:00-05:00',
  ]);
  assert.deepEqual(startOptions('2026-12-11', '00:05', 'Asia/Kathmandu'), ['2026-12-11T00:05:00+05:45']);
  assert.equal(instant('2026-12-11T00:05:00+05:45'), instant('2026-12-10T18:20:00'));
});

// Exercise the production client without native storage, a network or a real account.
const { outputText } = ts.transpileModule(readFileSync(new URL('../services/agents.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
});
const load = compileFunction(outputText, ['require', 'exports', 'fetch', 'setTimeout']);
const root = 'https://example.invalid/me/agents';
function client(responses, token = 'app-login') {
  const calls = [];
  const exports = {};
  const modules = { './config': { API_BASE_URL: 'https://example.invalid' }, './auth': { getToken: async () => token } };
  load(name => modules[name], exports, async (url, { method, body, headers, signal }) => {
    calls.push({ method, url, body: body && JSON.parse(body), auth: headers.Authorization });
    const result = responses.shift();
    if (result === 'timeout') {
      return new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('aborted'))));
    }
    return result instanceof Response ? result : Response.json(result);
  }, callback => setTimeout(callback, 5));
  return { ...exports, calls };
}

test('the copyable Muse request contains a public schema and no login or connection details', () => {
  const { museSetupRequest } = client([], 'private-login');
  const text = museSetupRequest('https://example.invalid/agent/v1/openapi.json');
  assert.match(text, /https:\/\/example.invalid\/agent\/v1\/openapi.json/);
  assert.match(text, /coverage_note.*ZenRun-only/);
  assert.match(text, /Waiting for your approval in ZenRun/);
  assert.doesNotMatch(text, /private-login|zr_agent_|\/me\/agents/);
});

test('management uses only app login, including after setup, and encodes cursors and opaque IDs', async () => {
  const { agentsApi, calls } = client([{ credential: 'one-time' }, {}, {}, {}, new Response(null, { status: 204 })]);
  const settings = { name: 'Muse', time_zone: 'UTC', propose_runs: false, propose_walks: false };
  await agentsApi.create(settings);
  await agentsApi.list('a+b=');
  await agentsApi.proposals('recent', 'a&b');
  await agentsApi.update('c/d', { propose_walks: true });
  await agentsApi.disconnect('c/d');
  assert.ok(calls.every(call => call.auth === 'Bearer app-login'));
  assert.deepEqual(calls.map(call => [call.method, call.url.slice(root.length), call.body]), [
    ['POST', '', settings], ['GET', '?cursor=a%2Bb%3D', undefined],
    ['GET', '/proposals?state=recent&cursor=a%26b', undefined],
    ['PATCH', '/c%2Fd', { propose_walks: true }], ['DELETE', '/c%2Fd', undefined],
  ]);
});

const approval = { fields: { category: 'outdoor' }, version: 'preview', distinct: true };
const pending = { status: 'pending' };

test('a lost approval response reads current state once and never repeats the write', async () => {
  const approved = { status: 'approved', activity_id: 5 };
  const { decideProposal, calls } = client([pending, 'timeout', approved]);
  assert.deepEqual(await decideProposal('p', approval, () => true), approved);
  assert.deepEqual(calls.map(c => [c.method, c.url]), [
    ['GET', `${root}/proposals/p`], ['POST', `${root}/proposals/p/approve`], ['GET', `${root}/proposals/p`],
  ]);
  assert.deepEqual(calls[1].body, { category: 'outdoor', preview_version: 'preview', confirm_distinct: true });
});

test('an unavailable, cancelled or abandoned review sends no decision', async () => {
  const { decideProposal, calls } = client(['timeout', { status: 'cancelled' }, pending]);
  await assert.rejects(decideProposal('p', approval, () => true), { code: 'timeout' });
  await decideProposal('p', approval, () => true);
  await decideProposal('p', undefined, () => false);
  assert.deepEqual(calls.map(c => c.method), ['GET', 'GET', 'GET']);
});

test('changed previews surface the server conflict and rejection sends no approval fields', async () => {
  const conflict = Response.json({ detail: 'Review again', code: 'preview_changed' }, { status: 409 });
  const { decideProposal, calls } = client([pending, conflict, pending, { status: 'rejected' }]);
  await assert.rejects(decideProposal('p', approval, () => true), { status: 409, code: 'preview_changed' });
  await decideProposal('p', undefined, () => true);
  assert.equal(calls[3].url, `${root}/proposals/p/reject`);
  assert.equal(calls[3].body, undefined);
});
