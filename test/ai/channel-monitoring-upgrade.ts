import assert from 'node:assert/strict';
import { api } from '../../backends/worker/src/api';
import { AiStore } from '../../backends/worker/src/lib/ai/store';
import { aiEntry, recordAiObservation } from '../../shared/ai-runtime';
import { encryptAiCredential } from '../../backends/worker/src/lib/ai/credentials';
import type { DBAdapter } from '../../backends/worker/src/lib/db/adapter';
import type { Env } from '../../backends/worker/src/types';

/** Seed genuine pre-monitoring-schema rows, then test the production migration and API. */
export async function verifyChannelMonitoringUpgrade(db: DBAdapter, upgrade: () => Promise<void>, env: Env) {
  const store = new AiStore(db), channels: string[] = [], models: string[] = [];
  const beforeFetch = globalThis.fetch;
  const priorRuntime = await db.queryOne<{ json: string; revision: string }>('SELECT json,revision FROM ai_runtime WHERE id=1');
  const state = JSON.parse(priorRuntime.json), originals: any[] = [];
  const matrices = [
    { name: 'empty', rows: [] },
    { name: 'unanimous', rows: [[600, 0, 1], [600, 0, 1]] },
    { name: 'interval-only', rows: [[120, 1, 1], [600, 1, 1]] },
    { name: 'enabled-only', rows: [[300, 0, 1], [300, 1, 1]] },
    { name: 'public-only', rows: [[300, 1, 0], [300, 1, 1]] },
    { name: 'all-mixed', rows: [[120, 1, 1], [600, 0, 0]] },
  ];
  for (const fixture of matrices) {
    const id = crypto.randomUUID(), revision = crypto.randomUUID(); channels.push(id);
    await db.execute(store.sql('INSERT INTO ai_channels(id,name,base_url,protocol,credential_ciphertext,revision,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)'),
      [id, 'Monitoring upgrade ' + fixture.name, 'https://provider.example/v1', 'openai', await encryptAiCredential('fixture-upgrade-monitoring-key', id, env.ADMIN_TOKEN), revision, 1, 2]);
    for (const [index, values] of fixture.rows.entries()) {
      const mid = crypto.randomUUID(), mr = crypto.randomUUID(); models.push(mid);
      await db.execute(store.sql('INSERT INTO ai_models(id,channel_id,name,model_id,interval_sec,timeout_ms,enabled,is_public,revision,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)'),
        [mid, id, fixture.name + index, fixture.name + index, values[0], 1000, values[1], values[2], mr, 1, 2]);
      const entry = aiEntry({ revision: mr }, revision);
      recordAiObservation(entry, { checkedAt: 1700000000, outcome: 'ok', latencyMs: 12, statusCode: 200, revision: mr, channelRevision: revision, runId: mid }, values[0], 3);
      state.models[mid] = entry;
      await db.execute(store.sql('INSERT INTO ai_daily(model_id,days_json) VALUES(?,?)'), [mid, '[{"date":"2023-11-13","total":9,"ok":8,"exact":true}]']);
    }
    originals.push({ id, fixture });
  }
  await db.execute(store.sql('UPDATE ai_runtime SET json=? WHERE id=1'), [JSON.stringify(state)]);
  const selects = [
    'SELECT id,channel_id,name,model_id,interval_sec,timeout_ms,enabled,is_public,revision,created_at,updated_at FROM ai_models ORDER BY id', 'SELECT * FROM ai_daily ORDER BY model_id', 'SELECT * FROM ai_runtime',
    'SELECT id,name,base_url,protocol,credential_ciphertext,revision,created_at,updated_at FROM ai_channels ORDER BY id',
  ];
  // The enclosing protocol upgrade also adds fields to ai_models, so compare pre-existing keys only.
  const before = await Promise.all(selects.map(query => db.query<any>(query)));
  await upgrade();
  for (const [i, query] of selects.entries()) {
    const after = await db.query<any>(query);
    assert.deepEqual(after.map((row, index) => Object.fromEntries(Object.keys(before[i][index]).map(key => [key, row[key]]))), Array.from(before[i]), 'migration preserves all pre-existing values: ' + query);
  }
  const req = async (method: string, path: string, input?: unknown, code = 200) => {
    const response = await api.fetch(new Request('https://fixture.test' + path, {
      method, headers: { authorization: `Bearer ${env.ADMIN_TOKEN}`, 'content-type': 'application/json' },
      body: input === undefined ? undefined : JSON.stringify(input),
    }), env, { waitUntil() {} } as ExecutionContext);
    const text = await response.text(); assert.equal(response.status, code, `${method} ${path}: ${text}`);
    return JSON.parse(text);
  };
  try {
    for (const { id, fixture } of originals) {
      const path = '/api/admin/ai/channels/' + id;
      let channel = (await req('GET', path)).channel;
      const raw = await store.channel(id);
      if (fixture.name === 'empty' || fixture.name === 'unanimous') {
        const expected = fixture.rows[0] ?? [300, 1, 0];
        assert.deepEqual([raw.interval_sec, raw.enabled, raw.is_public], expected);
        assert.deepEqual([channel.intervalSec, channel.enabled, channel.isPublic], [expected[0], !!expected[1], !!expected[2]]);
        assert.equal(channel.monitoringMigration, undefined);
        continue;
      }
      assert.deepEqual([raw.interval_sec, raw.enabled, raw.is_public], [null, null, null], 'any mixed legacy field leaves the whole triple unconfirmed');
      const summary = { modelCount: fixture.rows.length, intervals: [...new Set(fixture.rows.map((r: number[]) => r[0]))].sort((a,b) => a-b),
        enabledCount: fixture.rows.filter((r: number[]) => r[1]).length, publicCount: fixture.rows.filter((r: number[]) => r[2]).length };
      assert.deepEqual(channel.monitoringMigration, summary);
      assert.deepEqual((await req('GET', '/api/admin/ai/channels')).channels.find((c: any) => c.id === id).monitoringMigration, summary);
      assert.deepEqual([channel.intervalSec, channel.enabled, channel.isPublic], [Math.max(...summary.intervals), false, false], 'pending candidate is conservative, not a public union');
      const oldModels = (await store.models()).filter(m => m.channelId === id).sort((a,b) => a.name.localeCompare(b.name));
      assert.deepEqual(oldModels.map(m => [m.intervalSec, +m.enabled, +m.isPublic]), fixture.rows);
      for (const m of oldModels) {
        assert.equal(m.live.total, 1); assert.equal(m.recent.length, 1);
        await req('GET', '/api/public/ai/models/' + m.id, undefined, m.isPublic ? 200 : 404);
        await req('GET', '/api/public/ai/models/' + m.id + '/history', undefined, m.isPublic ? 200 : 404);
        assert.equal((await req('GET', '/api/public/ai/models')).models.some((p: any) => p.id === m.id), m.isPublic, 'legacy public list respects effective visibility even when paused');
      }
      // Rename-only updates are backwards compatible and may not implicitly confirm.
      const { intervalSec: _i, enabled: _e, isPublic: _p, monitoringMigration: _m, ...metadata } = channel;
      channel = (await req('PUT', path, { ...metadata, name: channel.name + ' renamed' })).channel;
      assert.deepEqual(channel.monitoringMigration, summary);
      const baseline = await db.query<any>(store.sql('SELECT * FROM ai_models WHERE channel_id=? ORDER BY id'), [id]);
      for (const patch of [
        { intervalSec: 300, enabled: true, isPublic: true },
        { confirmMonitoringMigration: true },
        { confirmMonitoringMigration: true, intervalSec: 300, enabled: false },
        { confirmMonitoringMigration: false, intervalSec: 300, enabled: false, isPublic: false },
      ]) await req('PUT', path, { ...metadata, revision: channel.revision, ...patch }, 400);
      assert.deepEqual(await db.query<any>(store.sql('SELECT * FROM ai_models WHERE channel_id=? ORDER BY id'), [id]), baseline);
      const added = (await req('POST', '/api/admin/ai/models', { channelId: id, name: 'Pending new model', modelId: 'pending-new', timeoutMs: 1000, intervalSec: 60, enabled: true, isPublic: true }, 201)).model;
      assert.deepEqual([added.intervalSec, added.enabled, added.isPublic], [Math.max(...summary.intervals), false, false], 'new legacy-channel models never inherit public/enabled union');
      await req('GET', '/api/public/ai/models/' + added.id, undefined, 404);
      const old = oldModels[0];
      const edited = (await req('PUT', '/api/admin/ai/models/' + old.id, { ...old, intervalSec: 86400, enabled: !old.enabled, isPublic: !old.isPublic })).model;
      assert.deepEqual([edited.intervalSec, edited.enabled, edited.isPublic], [old.intervalSec, old.enabled, old.isPublic], 'old payload cannot modify pending legacy effective settings');
      assert.equal(edited.live.total, 1); assert.deepEqual(edited.recent, old.recent);
      if (fixture.name === 'all-mixed') {
        const remoteIds = [...oldModels.map(m => m.modelId), added.modelId, 'pending-synced'];
        globalThis.fetch = async (input, init) => {
          assert.equal(String(input), 'https://provider.example/v1/models'); assert.equal(init?.method, 'GET');
          return Response.json({ data: remoteIds.map(id => ({ id })) });
        };
        await req('POST', path + '/sync', { revision: channel.revision });
        const synced = (await store.models()).find(m => m.channelId === id && m.modelId === 'pending-synced')!;
        assert.ok(synced);
        assert.deepEqual([synced.intervalSec, synced.enabled, synced.isPublic], [600, false, false], 'sync additions in pending channels remain conservative and private');
        await req('GET', '/api/public/ai/models/' + synced.id, undefined, 404);
      }
      const rawBeforeConfirm = await db.query<any>(store.sql('SELECT * FROM ai_models WHERE channel_id=? ORDER BY id'), [id]);
      const runtimeBeforeConfirm = await db.query('SELECT * FROM ai_runtime');
      const daysBeforeConfirm = await db.query('SELECT * FROM ai_daily ORDER BY model_id');
      channel = (await req('PUT', path, { ...metadata, revision: channel.revision, intervalSec: 600, enabled: false, isPublic: false, confirmMonitoringMigration: true })).channel;
      assert.equal(channel.monitoringMigration, undefined);
      assert.deepEqual([channel.intervalSec, channel.enabled, channel.isPublic], [600, false, false]);
      assert.deepEqual(await db.query<any>(store.sql('SELECT * FROM ai_models WHERE channel_id=? ORDER BY id'), [id]), rawBeforeConfirm, 'confirmation uses inheritance, not destructive per-model copies');
      const afterConfirm = JSON.parse((await db.queryOne<any>('SELECT json FROM ai_runtime WHERE id=1')).json);
      const beforeConfirm = JSON.parse((runtimeBeforeConfirm[0] as any).json);
      const observations = (state: any) => ({ ...state, models: Object.fromEntries(Object.entries(state.models).map(([id, value]: [string, any]) => {
        const { nextCheckAt: _due, ...entry } = value; return [id, entry];
      })) });
      assert.deepEqual(observations(afterConfirm), observations(beforeConfirm), 'confirmation retains runtime observations/recent/counters; normal due times may be recomputed');
      assert.deepEqual(await db.query('SELECT * FROM ai_daily ORDER BY model_id'), daysBeforeConfirm, 'confirmation retains exact daily history');
      for (const m of (await store.models()).filter(m => m.channelId === id)) {
        assert.deepEqual([m.intervalSec, m.enabled, m.isPublic], [600, false, false]);
        await req('GET', '/api/public/ai/models/' + m.id, undefined, 404);
        await req('GET', '/api/public/ai/models/' + m.id + '/history', undefined, 404);
      }
      await req('PUT', path, { ...metadata, intervalSec: 120, enabled: true, isPublic: true, confirmMonitoringMigration: true }, 409);
    }
    console.log(`PASS AI ${db.type} channel monitoring upgrade: unanimous/empty, independent mixed fields, candidates, privacy, explicit confirmation and exact data retention`);
  } finally {
    globalThis.fetch = beforeFetch;
    for (const id of channels) { const c = await store.channel(id); await store.remove('channels', id, c.revision); }
    await db.execute(store.sql('UPDATE ai_runtime SET json=?,revision=? WHERE id=1'), [priorRuntime.json, priorRuntime.revision]);
  }
}
