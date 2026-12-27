import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { build } from 'esbuild';
import { workerBundlePlugins } from '../helpers/bundle-worker.mjs';
import { migrationPlan } from '../../scripts/db/build-schema-bootstrap.mjs';
import fixture from '../fixtures/agent-telemetry-config.json' with { type: 'json' };

const bundle = await build({ stdin: { resolveDir: process.cwd(), contents: `
  import { agentRoutes } from './backends/worker/src/lib/agent/routes';
  import { handleAgentConfigurationExchange } from './backends/worker/src/lib/agent/runtime-config';
  export { writeSettings, clearSetting } from './backends/worker/src/lib/settings/store';
  export const app = agentRoutes.post('/exchange/:token', handleAgentConfigurationExchange);
` }, bundle: true, platform: 'node', format: 'esm', write: false, plugins: workerBundlePlugins() });
const { app, writeSettings, clearSetting } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);
const db = new DatabaseSync(':memory:');
for (const file of migrationPlan()) for (const sql of file.statements) db.exec(sql);
// Run the actual D1 adapter against SQLite, including the compare-and-swap batch.
const env = { DB: {
  prepare: sql => ({ bind: (...params) => ({
    all: () => ({ results: db.prepare(sql).all(...params), meta: {} }),
    run: () => ({ meta: db.prepare(sql).run(...params) }),
  }) }),
  batch(statements) {
    db.exec('BEGIN');
    try { const results = statements.map(s => s.run()); db.exec('COMMIT'); return results; }
    catch (error) { db.exec('ROLLBACK'); throw error; }
  },
} };
const now = Math.floor(Date.now() / 1000);
db.exec("INSERT INTO agents(id,name,token,created_at,updated_at) VALUES('a','test','fixture',1,1)");
const admin = '/api/admin/agents/a/keepalive';
async function call(path, method, body, status = 200) {
  const response = await app.request(`http://fixture.test${path}`, { method, body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }, env);
  const text = await response.text();
  assert.equal(response.status, status, text);
  return JSON.parse(text);
}
const installation = { config_path: null, executable_path: null, service_tier: null, auto_update_supported: false };
const poll = (keepalive, status) => call('/exchange/fixture', 'POST', { config: { ...fixture.core, collect_system_meta: false }, revision: null, installation, keepalive }, status);
const save = (config, expected_revision, status) => call(admin, 'PUT', { config, expected_revision }, status);
const off = { enabled: false, mode: 'smart', target_centi: 1, duration_secs: 0, resume: false };
const on = { enabled: true, mode: 'fixed', target_centi: 200, duration_secs: 1800, resume: true };
const report = { revision: null, config: off, capacity_centi: 200, running: false, natural_centi: 3, extra_centi: 0, expires_at: null, error: null };
const enable = () => writeSettings(env, { 'security.allowAgentCommands': true });
assert.deepEqual(await poll(null), { ok: true, runtime_config: null });
assert.deepEqual(await call(admin, 'GET'), { reported: null, reported_at: null, desired: null, desired_revision: null, allowed: false });
assert.equal((await poll(report)).keepalive_allowed, false);
await save(on, null, 403);
await enable();
assert.equal((await poll(report)).keepalive_allowed, undefined);
await save(on, null, 409);
db.exec(`INSERT INTO machine_live(agent_id,updated_at,reported_at,probe_capabilities) VALUES('a',1,${now},'["commands","cpu_keepalive_v1"]')`);
for (const invalid of [{ revision: 'invalid' }, { capacity_centi: 0 }, { extra_centi: -1 }, { error: 42 }, { natural_centi: null }, { expires_at: 0.5 }]) await poll({ ...report, ...invalid }, 400);
for (const invalid of [{ mode: 'x' }, { target_centi: 0 }, { target_centi: 1.5 }, { target_centi: 201 }, { duration_secs: 5 }, { enabled: 1 }, { resume: null }, { extra: 0 }]) await save({ ...on, ...invalid }, null, 400);
await save(on, 'invalid', 400);
const { revision } = await save(on, null);
assert.match(revision, /^[a-f0-9]{32}$/);
await save(off, null, 409);
const state = await call(admin, 'GET');
assert.ok(state.reported_at >= now);
assert.deepEqual(state, { reported: report, reported_at: state.reported_at, desired: on, desired_revision: revision, allowed: true });
const result = await poll(report);
assert.ok(result.keepalive.issued_at >= now);
assert.deepEqual(result, { ok: true, runtime_config: null, keepalive_allowed: true, keepalive: { config: on, issued_at: result.keepalive.issued_at, revision } });
assert.equal((await poll({ ...report, revision })).keepalive, null);
db.exec('UPDATE agent_keepalive SET issued_at=1');
assert.equal((await poll(report)).keepalive, null);
assert.equal((await call(admin, 'GET')).start_expired, true);
await save(on, revision);
await clearSetting(env, 'security.allowAgentCommands');
await enable();
const revoked = await poll(report);
assert.equal(revoked.keepalive.config.enabled, false);
db.exec('UPDATE machine_live SET reported_at=1');
await save(on, revoked.keepalive.revision, 409);
const stop = await save(off, revoked.keepalive.revision);
db.exec('UPDATE agent_keepalive SET issued_at=1');
assert.equal((await poll(report)).keepalive.revision, stop.revision);
db.exec("DELETE FROM agents WHERE id='a'");
assert.equal(db.prepare('SELECT COUNT(*) AS n FROM agent_keepalive').get().n, 0);
db.close();
console.log('PASS Worker agent keepalive: permissions, capacity, CAS, independent ACK, start TTL, revoke, offline stop, deletion');
