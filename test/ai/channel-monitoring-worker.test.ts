import assert from 'node:assert/strict';
import { api } from '../../backends/worker/src/api';
import { AiStore } from '../../backends/worker/src/lib/ai/store';
import { getDB } from '../../backends/worker/src/lib/db/factory';
import { runAiTick } from '../../backends/worker/src/lib/ai/runtime';
import { beginAnalyticsBatch } from '../../backends/worker/src/lib/analytics-engine';
import { ExternalRequestBudget } from '../../backends/worker/src/lib/http/request-budget';
import { loadPresentation, savePresentation } from '../../backends/worker/src/lib/presentation/store';
import type { Env } from '../../backends/worker/src/types';

const monitoring = (value: any) => [value.intervalSec, value.enabled, value.isPublic];
const observations = ({ nextCheckAt: _due, ...entry }: any) => entry;

/** Shared by the D1 and real PostgreSQL management runners; no upstream network. */
export async function channelMonitoringScenario(env: Env) {
  const db = getDB(env), store = new AiStore(db), created: string[] = [];
  const beforeFetch = globalThis.fetch, beforeNow = Date.now, writer = env.UPTIME;
  const feature = await loadPresentation(env);
  let now = Math.floor(Date.UTC(2026, 6, 12, 12) / 1000), calls = 0, status = 200;
  let mutate: (() => Promise<void>) | undefined;
  let remote = ['manual', 'imported', 'synced'];
  Date.now = () => now * 1000;
  env.UPTIME = { writeDataPoint() {} } as AnalyticsEngineDataset;
  const req = async (method: string, path: string, body?: unknown, expected = 200) => {
    const response = await api.fetch(new Request('https://fixture.test' + path, {
      method, headers: { authorization: `Bearer ${env.ADMIN_TOKEN}`, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    }), env, { waitUntil() {} } as ExecutionContext);
    const text = await response.text();
    assert.equal(response.status, expected, `${method} ${path}: ${text}`);
    assert.doesNotMatch(text, /channel-monitoring-fixture-key|credential_ciphertext/);
    return JSON.parse(text);
  };
  const channelPath = (id: string) => `/api/admin/ai/channels/${id}`;
  const modelPath = (id: string) => `/api/admin/ai/models/${id}`;
  const tick = async (id: string) => {
    const owner = crypto.randomUUID();
    await db.execute(store.sql('UPDATE cron_tick_lease SET owner=?,lease_until=? WHERE id=1'), [owner, now + 120]);
    beginAnalyticsBatch(env);
    await runAiTick(env, now, owner, async () => {}, new ExternalRequestBudget(), { ids: new Set([id]) });
  };
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    assert.ok(url.startsWith('https://provider.example/'), `unexpected real network: ${url}`);
    if (init?.method === 'GET') return Response.json({ data: remote.map(id => ({ id })) });
    calls++;
    if (mutate) { const mutation = mutate; mutate = undefined; await mutation(); }
    return Response.json(status === 200 ? { choices: [{ message: { content: 'OK' } }] } : { error: { code: 'rate_limit_exceeded' } },
      { status, headers: status === 429 ? { 'retry-after': '7200' } : {} });
  };
  try {
    await savePresentation(env, { ...feature.config, aiEnabled: true, aiOnMonitorPage: true }, feature.revision);
    let channel = (await req('POST', '/api/admin/ai/channels', {
      name: 'Channel monitoring contract', baseUrl: 'https://provider.example/v1', protocol: 'openai', apiKey: 'channel-monitoring-fixture-key',
    }, 201)).channel;
    created.push(channel.id);
    assert.deepEqual(monitoring(channel), [300, true, false]);
    for (const patch of [{ intervalSec: 59 }, { intervalSec: 86401 }, { intervalSec: 1.5 }, { intervalSec: '300' }, { enabled: 0 }, { isPublic: 'true' }]) {
      await req('PUT', channelPath(channel.id), { ...channel, ...patch }, 400);
    }
    channel = (await req('PUT', channelPath(channel.id), { ...channel, intervalSec: 120, isPublic: true })).channel;
    channel = (await req('PUT', channelPath(channel.id), { name: channel.name + ' renamed', baseUrl: channel.baseUrl, protocol: channel.protocol, revision: channel.revision })).channel;
    assert.deepEqual(monitoring(channel), [120, true, true], 'old metadata-only update payload retains monitoring policy');
    const create = async (name: string, extra = {}) => (await req('POST', '/api/admin/ai/models', {
      channelId: channel.id, name, modelId: name, timeoutMs: 1000,
      request: { prompt: 'Reply OK.', maxOutputTokens: 64, expectedText: '', stream: false }, ...extra,
    }, 201)).model;
    let manual = await create('manual', { intervalSec: 86400, enabled: false, isPublic: false, inputPricePerMillion: 2, outputPricePerMillion: 4 });
    assert.deepEqual(monitoring(manual), [120, true, true], 'legacy create payload cannot override channel');
    const imported = await create('imported');
    await req('POST', channelPath(channel.id) + '/sync', { revision: channel.revision });
    const synced = (await store.models()).find(m => m.channelId === channel.id && m.modelId === 'synced')!;
    assert.ok(synced, 'discovery creates a model');
    assert.deepEqual(monitoring(synced), [120, true, true]);
    const target = (await req('POST', '/api/admin/ai/channels', { name: 'Move target policy', baseUrl: channel.baseUrl, protocol: channel.protocol, apiKey: 'channel-monitoring-fixture-key', intervalSec: 600, enabled: false, isPublic: false }, 201)).channel;
    created.push(target.id);
    let moved = (await req('PUT', modelPath(imported.id), { ...imported, channelId: target.id, intervalSec: 60, enabled: true, isPublic: true })).model;
    assert.deepEqual(monitoring(moved), [600, false, false], 'model transfer inherits destination policy, not stale source settings');
    moved = (await req('PUT', modelPath(moved.id), { ...moved, channelId: channel.id })).model;
    assert.deepEqual(monitoring(moved), [120, true, true]);
    manual = (await req('PUT', modelPath(manual.id), { ...manual, intervalSec: 60, enabled: false, isPublic: false })).model;
    assert.deepEqual(monitoring(manual), [120, true, true], 'legacy update payload is read-only');
    manual = (await req('PUT', modelPath(manual.id), { ...manual, intervalSec: 'obsolete', enabled: null, isPublic: 1 })).model;
    assert.deepEqual(monitoring(manual), [120, true, true], 'removed model monitoring fields are ignored, not validated as independent controls');
    const { intervalSec: _i, enabled: _e, isPublic: _p, ...newPayload } = manual;
    manual = (await req('PUT', modelPath(manual.id), { ...newPayload, name: 'Manual edited without legacy fields' })).model;
    assert.deepEqual(monitoring(manual), [120, true, true], 'new model update omits inherited fields');
    await req('POST', '/api/admin/ai/models', { ...newPayload, id: undefined, revision: undefined, name: 'timeout boundary', modelId: 'timeout', timeoutMs: 60000 }, 201);
    // With a 60s effective interval, equality is invalid even when a stale model payload claims a longer one.
    const timeoutModel = (await store.models()).find(m => m.channelId === channel.id && m.modelId === 'timeout')!;
    await req('PUT', channelPath(channel.id), { ...channel, intervalSec: 60 }, 400);
    await req('DELETE', modelPath(timeoutModel.id), { revision: timeoutModel.revision });
    await tick(manual.id);
    manual = await store.model(manual.id);
    assert.equal(calls, 1); assert.equal(manual.recent.length, 1);
    const runtimeBefore = (await store.runtime()).state.models[manual.id];
    const daily = '[{"date":"2026-07-11","total":7,"ok":6,"availabilityPct":85.71428571428571,"avgLatencyMs":12,"exact":true}]';
    await db.execute(store.sql('INSERT INTO ai_daily(model_id,days_json) VALUES(?,?)'), [manual.id, daily]);
    const publicPath = '/api/public/ai/models/' + manual.id;
    await req('GET', publicPath); await req('GET', publicPath + '/history');
    channel = (await req('PUT', channelPath(channel.id), { ...channel, intervalSec: 60, enabled: false })).channel;
    for (const m of [manual, imported, synced]) assert.deepEqual(monitoring(await store.model(m.id)), [60, false, true]);
    assert.deepEqual(observations((await store.runtime()).state.models[manual.id]), observations(runtimeBefore), 'channel monitoring edits never reset history, counters or recent; normal due time may be recomputed');
    assert.equal((await db.queryOne<any>(store.sql('SELECT days_json FROM ai_daily WHERE model_id=?'), [manual.id])).days_json, daily);
    now += 60; const beforePaused = calls; await tick(manual.id); assert.equal(calls, beforePaused, 'paused channel does not probe');
    const paused = (await req('GET', publicPath)).model;
    assert.equal(paused.live.freshness, 'paused');
    assert.ok((await req('GET', '/api/public/ai/models')).models.some((m: any) => m.id === manual.id), 'paused public models remain visible');
    await req('GET', publicPath + '/history');
    const disabledModel = await store.model(manual.id);
    await req('PUT', modelPath(manual.id), { ...disabledModel, intervalSec: 86400, timeoutMs: 60000 }, 400);
    await req('POST', '/api/admin/ai/models', { channelId: channel.id, name: 'Stale timeout create', modelId: 'stale-timeout-create', timeoutMs: 60000, intervalSec: 86400 }, 400);
    const disabled = await req('POST', modelPath(manual.id) + '/check', { revision: disabledModel.revision, channelRevision: channel.revision, confirmPaid: true }, 409);
    assert.equal(disabled.error, 'ai_disabled'); assert.equal(calls, beforePaused, 'latest-revision paid manual check cannot probe a paused channel');
    channel = (await req('PUT', channelPath(channel.id), { ...channel, enabled: true })).channel;
    await tick(manual.id); assert.equal(calls, beforePaused, 'resuming does not trigger an immediate paid burst');
    now += 60;
    await tick(manual.id); assert.equal(calls, beforePaused + 1, 'resumed checks use the new effective interval');
    assert.equal((await store.model(manual.id)).live.total, 2);
    now += 59; await tick(manual.id); assert.equal(calls, beforePaused + 1);
    now++; status = 429; await tick(manual.id);
    const limited = await store.model(manual.id), backoff = (await store.runtime()).state;
    assert.equal(limited.live.nextCheckAt, now + 7200);
    channel = (await req('PUT', channelPath(channel.id), { ...channel, intervalSec: 300, isPublic: false })).channel;
    assert.deepEqual((await store.runtime()).state.channels[channel.id], backoff.channels[channel.id], 'monitoring edits retain channel retry-after');
    assert.deepEqual((await store.runtime()).state.models[manual.id], backoff.models[manual.id], 'monitoring edits retain model retry-after and observations');
    await req('GET', publicPath, undefined, 404); await req('GET', publicPath + '/history', undefined, 404);
    assert.ok(!(await req('GET', '/api/public/ai/models')).models.some((m: any) => m.id === manual.id));
    const hidden = await store.model(manual.id); assert.equal(hidden.live.total, 3); assert.equal(hidden.recent.length, 3);
    assert.equal((await db.queryOne<any>(store.sql('SELECT days_json FROM ai_daily WHERE model_id=?'), [manual.id])).days_json, daily);
    // Stale editor payload cannot restore public visibility or its old interval.
    await req('PUT', modelPath(manual.id), { ...hidden, intervalSec: 60, enabled: false, isPublic: true });
    assert.deepEqual(monitoring(await store.model(manual.id)), [300, true, false]);
    now += 300; const beforeBackoff = calls; await tick(manual.id); assert.equal(calls, beforeBackoff);
    const staleChannel = channel;
    channel = (await req('PUT', channelPath(channel.id), { ...channel, intervalSec: 600 })).channel;
    await req('PUT', channelPath(channel.id), { ...staleChannel, isPublic: true }, 409);
    await req('POST', modelPath(manual.id) + '/check', { revision: hidden.revision, channelRevision: staleChannel.revision, confirmPaid: true }, 409);
    assert.equal(calls, beforeBackoff);
    assert.deepEqual(monitoring(await store.model(manual.id)), [600, true, false]);
    channel = (await req('PUT', channelPath(channel.id), { ...channel, enabled: false })).channel;
    channel = (await req('PUT', channelPath(channel.id), { ...channel, enabled: true })).channel;
    assert.deepEqual((await store.runtime()).state.channels[channel.id], backoff.channels[channel.id], 'pause/resume retains channel retry-after');
    assert.deepEqual((await store.runtime()).state.models[manual.id], backoff.models[manual.id], 'pause/resume retains model retry-after and all observations');
    // Changing discovery cadence/pause cannot accidentally pause model monitoring.
    const schedule = await req('GET', '/api/admin/ai/channels');
    assert.equal(schedule.sync.intervalSec, 1800, 'model list discovery is separate from channel monitoring interval');
    const syncPausedBefore = schedule.sync.paused;
    await req('PUT', '/api/admin/ai/sync', { paused: true });
    now = limited.live.nextCheckAt; status = 200;
    await tick(manual.id); assert.equal(calls, beforeBackoff + 1);
    now += 599; await tick(manual.id); assert.equal(calls, beforeBackoff + 1, 'lengthened effective interval prevents early provider requests');
    now++; await tick(manual.id); assert.equal(calls, beforeBackoff + 2, 'lengthened effective interval checks at its new boundary');
    await req('PUT', '/api/admin/ai/sync', { paused: syncPausedBefore });
    // Optimistic fencing must still reject a paid result if monitoring changed in-flight.
    const current = await store.model(manual.id);
    mutate = async () => { channel = (await req('PUT', channelPath(channel.id), { ...channel, isPublic: true })).channel; };
    await req('POST', modelPath(manual.id) + '/check', { revision: current.revision, channelRevision: channel.revision, confirmPaid: true }, 409);
    assert.equal((await store.model(manual.id)).live.total, current.live.total, 'manual checks do not add scheduled history');
    // A pause may commit while asynchronous credential decryption is in progress.
    // Wrap only the test's WebCrypto boundary; perform real encryption/decryption unchanged.
    const subtle = crypto.subtle as any, decrypt = subtle.decrypt;
    let duringDecrypt: (() => Promise<void>) | undefined;
    subtle.decrypt = async (...args: any[]) => {
      if (duringDecrypt) { const callback = duringDecrypt; duringDecrypt = undefined; await callback(); }
      return decrypt.apply(subtle, args);
    };
    try {
      const beforeRace = calls;
      duringDecrypt = async () => { channel = (await req('PUT', channelPath(channel.id), { ...channel, enabled: false })).channel; };
      const stopped = await req('POST', modelPath(manual.id) + '/check', { revision: current.revision, channelRevision: channel.revision, confirmPaid: true }, 409);
      assert.equal(stopped.error, 'revision_conflict'); assert.equal(calls, beforeRace, 'pause during decrypt prevents manual upstream request');
      channel = (await req('PUT', channelPath(channel.id), { ...channel, enabled: true })).channel;
      now += channel.intervalSec;
      const observationsBeforeRace = observations((await store.runtime()).state.models[manual.id]);
      duringDecrypt = async () => { channel = (await req('PUT', channelPath(channel.id), { ...channel, enabled: false })).channel; };
      await tick(manual.id);
      assert.equal(calls, beforeRace, 'pause during decrypt prevents scheduled upstream request');
      assert.deepEqual(observations((await store.runtime()).state.models[manual.id]), observationsBeforeRace, 'aborted paid check does not mutate observations');
      assert.equal((await req('GET', publicPath)).model.live.freshness, 'paused');
    } finally { subtle.decrypt = decrypt; }
    console.log(`PASS AI ${db.type} channel monitoring: defaults, payload isolation, inheritance, pause/public, history, cadence, backoff, CAS and decrypt-pause races`);
  } finally {
    globalThis.fetch = beforeFetch; Date.now = beforeNow; env.UPTIME = writer;
    for (const id of created) { const c = await store.channel(id); await store.remove('channels', id, c.revision); }
    const current = await loadPresentation(env); await savePresentation(env, feature.config, current.revision);
  }
}
