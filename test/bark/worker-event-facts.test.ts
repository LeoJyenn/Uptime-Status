// node test/helpers/build.mjs test/bark/worker-event-facts.test.ts --run
// Only a local, in-memory D1 fixture; no provider, agent or notification network traffic.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { defaultPresentation } from '../../shared/presentation';
import type { Env } from '../../backends/worker/src/types';
import { BOOTSTRAP_FILES } from '../../backends/worker/src/lib/db/schema-bootstrap';
import { getDB } from '../../backends/worker/src/lib/db/factory';
import { ExternalRequestBudget } from '../../backends/worker/src/lib/http/request-budget';
import { runClaimedTick } from '../../backends/worker/src/lib/jobs/tick';
import { newTickWriteBatch } from '../../backends/worker/src/lib/jobs/tick-commit';
import { AiStore } from '../../backends/worker/src/lib/ai/store';
import { runAiTick } from '../../backends/worker/src/lib/ai/runtime';
import { writeSettings } from '../../backends/worker/src/lib/settings/store';

const sql = new DatabaseSync(':memory:');
const env = {
  ADMIN_TOKEN: 'fixture-material', UPTIME: { writeDataPoint() {} }, DB: {
    prepare: (text: string) => ({ bind: (...args: (string | number | null)[]) => ({
      all: () => ({ results: sql.prepare(text).all(...args), meta: {} }),
      run: () => ({ meta: sql.prepare(text).run(...args) }),
    }) }),
    batch: (rows: { run(): unknown }[]) => rows.map(row => row.run()),
  },
} as unknown as Env;
const originalFetch = globalThis.fetch, originalNow = Date.now;
let now = 1_740_000_000, status = 503;
const outbox = () => {
  const rows = sql.prepare('SELECT event_id,payload_json FROM pending_notifications').all();
  sql.exec('DELETE FROM pending_notifications');
  return rows.map(row => ({ id: row.event_id, ...JSON.parse(String(row.payload_json)).event }));
};
async function check(id: string) {
  await runClaimedTick(env, now, 'fixture', async () => {}, new ExternalRequestBudget(), { ids: new Set([id]), deferNotifications: true });
  return outbox();
}
try {
  for (const file of BOOTSTRAP_FILES) for (const statement of file.statements) sql.exec(statement);
  Date.now = () => now * 1000;
  globalThis.fetch = async input => {
    const url = input instanceof Request ? input.url : String(input);
    if (url === 'https://site.example/') return new Response('test', { status });
    assert.equal(url, 'https://model.example/v1/chat/completions');
    return Response.json(status === 200 ? { choices: [{ message: { content: 'OK' } }] } : { error: { message: 'failed' } }, { status });
  };
  sql.exec(`INSERT OR REPLACE INTO cron_tick_lease VALUES (1,'fixture',${now + 86400},-1);
    INSERT INTO notifications(id,name,type,config_json,active,created_at,updated_at) VALUES ('n','Test','webhook','{}',1,1,1);
    INSERT INTO monitors(id,num_id,name,type,target,options_json,created_at,updated_at) VALUES ('site',1,'Site','http','https://site.example/',
      '{"alert_fail_threshold":2,"alert_recovery_threshold":2,"alert_repeat_interval_sec":60}',1,1);
    INSERT INTO agents(id,name,token,created_at,updated_at) VALUES ('a','Agent','fixture',1,1);
    INSERT INTO monitors(id,num_id,name,type,target,agent_id,options_json,created_at,updated_at) VALUES ('host',2,'Host','agent','Agent','a',
      '{"alerts":{"cpu":{"enabled":true,"threshold":80,"duration_sec":60,"recovery_pct":90}}}',1,1);
    INSERT INTO machine_live(agent_id,reported_at,cpu_usage,region,updated_at) VALUES ('a',${now},5,'Paris, FR',1)`);
  assert.deepEqual(await check('site'), []); // unconfirmed failure
  now += 60;
  const [down] = await check('site');
  assert.equal(down.status, 0);
  assert.equal(down.durationSec, undefined);
  now += 60;
  const [repeat] = await check('site');
  assert.equal(repeat.eventKey, 'repeat');
  assert.equal(repeat.durationSec, undefined);
  now += 60; status = 200;
  const [waiting] = await check('site');
  assert.equal(waiting.eventKey, 'repeat'); // recovery threshold not met yet
  assert.equal(waiting.durationSec, undefined);
  now += 60;
  const [up] = await check('site');
  assert.equal(up.id, `site:0-1@${now}`);
  assert.equal(up.durationSec, 180); // not from last repeat or pending first failure

  const [offline] = await check('host');
  assert.equal(offline.barkAgentId, 'a');
  assert.equal(offline.agentId, undefined);
  assert.equal(offline.location, 'Paris, FR');
  assert.equal(offline.id, `host:1->0@${now}`);
  const report = (cpu: number) => sql.prepare('UPDATE machine_live SET reported_at=?, cpu_usage=?').run(now, cpu);
  now += 60; report(90);
  const [online] = await check('host');
  assert.equal(online.durationSec, 60); // from confirmed offline, not stale heartbeat
  now += 60; report(95);
  const [high] = await check('host');
  assert.equal(high.id, `host:resource:cpu:entry@${now}`);
  assert.equal(high.resourceRule, 'cpu');
  assert.equal(high.durationSec, undefined);
  now += 60; report(10);
  sql.exec("UPDATE machine_live SET region='https://not-a-city.example/'");
  const [low] = await check('host');
  assert.equal(low.resourceRule, 'cpu');
  assert.equal(low.durationSec, 60); // from activation, not the earlier threshold crossing
  assert.equal(low.location, undefined);

  // Legacy state lacks an exact start. Never use last_alert_at, even if populated.
  sql.exec(`UPDATE live_state SET json=json_set(json, '$.site.st', 0, '$.site.stable_st', 0,
    '$.site.successes', 0, '$.site.last_alert_at', ${now}, '$.site.fails', 2) WHERE id='all'`);
  now += 60; await check('site');
  now += 60;
  const [legacy] = await check('site');
  assert.equal(legacy.status, 1);
  assert.equal(legacy.durationSec, undefined);
  sql.exec("UPDATE agents SET billing_alert_days=3, billing_auto_renew=0, billing_expires_at='2025-02-20'");
  now += 60; report(10);
  const [bill] = await check('host');
  assert.equal(bill.agentId, 'a'); // existing host-level routing identity is unchanged
  assert.equal(bill.barkAgentId, 'a');
  assert.equal(bill.resourceRule, 'billing');
  assert.equal(bill.durationSec, undefined);

  sql.prepare("INSERT OR REPLACE INTO presentation_state(id,config_json,revision,updated_at) VALUES ('main',?,'fixture',1)")
    .run(JSON.stringify({ ...defaultPresentation(), aiEnabled: true }));
  await writeSettings(env, { 'monitor.defaultRetries': 1 });
  const db = getDB(env), store = new AiStore(db);
  const channel = await store.saveChannel({ name: 'Test channel', baseUrl: 'https://model.example/v1', protocol: 'openai', apiKey: 'fixture' }, env.ADMIN_TOKEN);
  const model = await store.saveModel({ channelId: channel.id, name: 'Test model', modelId: 'test', intervalSec: 300, timeoutMs: 5000, enabled: true, isPublic: false,
    request: { prompt: 'Test', expectedText: 'OK', maxOutputTokens: 64, stream: false } });
  async function ai(response: number) {
    status = response;
    const batch = newTickWriteBatch();
    await runAiTick(env, now, 'fixture', async () => {}, new ExternalRequestBudget(), { batch });
    await db.commit(batch.writes);
    return outbox();
  }
  const [fault] = await ai(503);
  assert.equal(fault.aiChannelName, 'Test channel');
  assert.equal(fault.aiChannelId, channel.id);
  assert.equal(fault.durationSec, undefined);
  now += 600;
  await writeSettings(env, { 'maintenance.enabled': true });
  assert.deepEqual(await ai(200), []);
  now += 300;
  assert.deepEqual(await ai(200), []);
  now += 60;
  await writeSettings(env, { 'maintenance.enabled': false });
  const [recovered] = await ai(200);
  assert.equal(recovered.aiChannelName, 'Test channel');
  assert.equal(recovered.status, 1);
  assert.equal(recovered.durationSec, 600); // not extended to the second success or delivery
  now += 600;
  await ai(503);
  const { state } = await store.runtime();
  state.models[model.id].failureSinceEstimated = true;
  sql.prepare('UPDATE ai_runtime SET json=?').run(JSON.stringify(state));
  now += 600;
  const [estimated] = await ai(200);
  assert.equal(estimated.status, 1);
  assert.equal(estimated.durationSec, undefined);
  console.log('PASS Worker event facts: HTTP retries/repeats, agent liveness/resources, AI maintenance/estimates and event IDs');
} finally {
  globalThis.fetch = originalFetch;
  Date.now = originalNow;
  sql.close();
}
