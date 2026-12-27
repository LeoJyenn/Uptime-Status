// 验证命令租约、过期拒绝与原子完成。
// Check command leases, expiration rejection, and atomic completion.

import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { Miniflare } from 'miniflare';
import { workerBundlePlugins } from '../helpers/bundle-worker.mjs';

const bundle = await build({
  stdin: { resolveDir: process.cwd(), contents: `
    import { submitCommandResult } from './backends/worker/src/lib/agent/commands';
    import { commandsSQL } from './backends/worker/src/lib/db/sql/commands';
    import { getDB } from './backends/worker/src/lib/db/factory';
    export default { async fetch(request, env) {
      const input = await request.json();
      if (input.direct) return Response.json(await getDB(env).execute(commandsSQL.d1.complete, [1, 'late', input.now, input.id, input.lease_token, input.now]));
      return Response.json(await submitCommandResult(env, { id: 'agent' }, input, input.now));
    }};
  ` },
  bundle: true, format: 'esm', platform: 'neutral', target: 'es2022', write: false, logLevel: 'error',
  plugins: [{ name: 'unused-postgres', setup(b) {
    b.onResolve({ filter: /^postgres$/ }, () => ({ path: 'postgres', namespace: 'stub' }));
    b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: 'export default function(){throw Error("unexpected postgres")}' }));
  } }],
});
const mf = new Miniflare({ modules: true, script: bundle.outputFiles[0].text, compatibilityDate: '2025-01-01', compatibilityFlags: ['nodejs_compat'], d1Databases: { DB: 'command-lease' } });
try {
  const db = await mf.getD1Database('DB');
  await db.exec('CREATE TABLE agent_commands(id TEXT PRIMARY KEY,agent_id TEXT,state TEXT,lease_token TEXT,lease_until INTEGER,ok INTEGER,message TEXT,completed_at INTEGER);');
  const now = 1800000000;
  const submit = async input => {
    const response = await mf.dispatchFetch('http://localhost/result', { method: 'POST', body: JSON.stringify({ id: 'command', lease_token: 'lease', ok: true, message: 'done', now, ...input }) });
    assert.equal(response.status, 200);
    return response.json();
  };
  const seed = (state, until) => db.prepare('INSERT OR REPLACE INTO agent_commands VALUES(?,?,?,?,?,NULL,NULL,NULL)').bind('command', 'agent', state, 'lease', until).run();
  await seed('leased', now + 120);
  assert.equal(await submit({ lease_token: 'wrong' }), 'stale');
  assert.equal(await submit({}), 'recorded');
  assert.equal(await submit({}), 'duplicate');
  await seed('leased', now - 5);
  assert.equal(await submit({}), 'stale');
  assert.equal((await submit({ direct: true })).rowsAffected, 0, 'atomic update rejects an expired lease');
  assert.equal((await db.prepare('SELECT state FROM agent_commands').first()).state, 'leased');
  await seed('expired', now + 120);
  assert.equal((await submit({ direct: true })).rowsAffected, 0, 'atomic update rechecks terminal state');
  await seed('leased', now + 120);
  assert.equal((await submit({ direct: true, lease_token: 'previous' })).rowsAffected, 0, 'atomic update rechecks replacement token');
  assert.equal(await submit({}), 'recorded');
  console.log('PASS Worker command lease: normal/retry, wrong/expired token and atomic completion guards');
} finally {
  await mf.dispose();
}

// Use an isolated D1 and the real HTTP handlers. No Agent or host process is started.
const worker = await build({ entryPoints: ['backends/worker/src/index.ts'], bundle: true, write: false, format: 'esm', target: 'es2022', plugins: workerBundlePlugins(), logLevel: 'error' });
const admin = 'command-fixture-admin';
const api = new Miniflare({
  modules: true, script: worker.outputFiles[0].text, compatibilityDate: '2025-01-01', compatibilityFlags: ['nodejs_compat'],
  analyticsEngineDatasets: { UPTIME: { dataset: 'command_fixture' } }, d1Databases: ['DB'],
  kvNamespaces: { CONFIG: 'command-fixture' }, bindings: { ADMIN_TOKEN: admin },
});
try {
  const db = await api.getD1Database('DB');
  const call = async (method, path, body, status = 200, auth = true) => {
    const res = await api.dispatchFetch('http://command.test' + path, {
      method, body: JSON.stringify(body), headers: { 'content-type': 'application/json', ...(auth ? { authorization: `Bearer ${admin}` } : {}) },
    });
    const text = await res.text();
    assert.equal(res.status, status, text);
    return JSON.parse(text);
  };
  await call('POST', '/api/auth/setup', { credential: admin, username: 'command-fixture', password: 'command-fixture-password' });
  const { id, token } = await call('POST', '/api/admin/agents', { name: 'Command fixture' }, 201);
  const path = `/api/admin/agents/${id}/commands`;
  const order = { action: 'uninstall', confirmAgentId: id };
  const issue = (status = 202) => call('POST', path, order, status);
  const poll = async () => (await call('GET', `/api/public/agent/jobs/${token}`, undefined, 200, false)).commands;
  const ack = (body, status) => call('POST', `/api/public/agent/commands/${token}/result`, body, status, false);
  const report = capabilities => call('POST', `/api/public/agent/push/${token}`, {
    jsonrpc: '2.0', id: 1, method: 'basicReport', params: { name: 'fixture', cpu_cores: 1, mem_total: 1024,
      version: '0.3.0', transport: 'http', report_interval_secs: 60, capabilities },
  }, 200, false);
  await call('POST', path, order, 401, false);
  assert.equal((await issue(403)).error, 'commands_disabled');
  await call('PUT', '/api/admin/settings', { 'security.allowAgentCommands': true });
  for (const confirmAgentId of [undefined, null, true, [id], 'other', id + ' ']) {
    assert.equal((await call('POST', path, { ...order, confirmAgentId }, 400)).error, 'uninstall_confirmation_required');
  }
  for (const ids of [[id], [id, 'other']]) await call('POST', '/api/admin/agents/batch-commands', { ...order, ids }, 400);
  assert.equal((await call('POST', path, { action: 'check_update' }, 400)).error, 'unknown_action');
  for (const caps of [['commands'], ['uninstall_v1'], ['commands', 'uninstall_v10']]) {
    await report(caps);
    assert.equal((await issue(409)).error, 'agent_unsupported');
  }
  const supported = ['commands', 'uninstall_v1'];
  await report(supported);
  assert.equal((await issue(409)).error, 'agent_offline');
  assert.deepEqual((await call('GET', path)).commands, []);
  const now = Math.floor(Date.now() / 1000);
  await db.prepare('UPDATE machine_live SET reported_at=? WHERE agent_id=?').bind(now, id).run();
  const removed = await issue();
  await report(['commands']);
  assert.deepEqual(await poll(), [], 'capability removed before delivery');
  await report(supported);
  const old = await issue();
  const current = await issue();
  const normal = await call('POST', path, { action: 'restart' }, 202);
  const age = (cmd, seconds) => db.prepare('UPDATE agent_commands SET queued_at=? WHERE id=?').bind(now - seconds, cmd.id).run();
  await age(old, 300);
  await age(normal, 301);
  await age(current, 240);
  const leased = await poll();
  assert.deepEqual(leased.map(c => c.id), [normal.id, current.id]);
  assert.equal(leased[1].action, 'uninstall');
  assert.equal(leased[1].lease_expires_at, now + 60);
  assert.deepEqual(await poll(), []);
  const result = { id: current.id, lease_token: leased[1].lease_token, ok: true };
  assert.equal((await ack({ ...result, lease_token: 'wrong' }, 409)).error, 'stale');
  assert.deepEqual(await ack(result), { ok: true, duplicate: false });
  assert.deepEqual(await ack(result), { ok: true, duplicate: true });
  const history = (await call('GET', path)).commands;
  for (const cmd of [removed, old]) assert.equal(history.find(c => c.id === cmd.id).state, 'expired');
  console.log('PASS Worker single-agent uninstall: confirmation, capability, TTL, lease and receipt');
} finally {
  await api.dispose();
}
