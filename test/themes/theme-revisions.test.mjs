// Exercise real D1 conditional SQL and both layout API shapes without a full install.
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { Miniflare } from 'miniflare';
import { workerBundlePlugins } from '../helpers/bundle-worker.mjs';

const bundle = await build({ stdin: { resolveDir: process.cwd(), contents: `
  import { panelLayoutRoutes as panels } from './backends/worker/src/lib/presentation/panel-layouts';
  import { presentationRoutes as pages } from './backends/worker/src/lib/presentation/routes';
  export default { fetch(req, env, ctx) {
    const app = req.url.includes('panel-layouts') ? panels : pages;
    return app.fetch(req, env, ctx);
  } };
` }, bundle: true, write: false, format: 'esm', target: 'es2022', plugins: workerBundlePlugins() });
const mf = new Miniflare({ modules: true, script: bundle.outputFiles[0].text, compatibilityDate: '2025-01-01',
  compatibilityFlags: ['nodejs_compat'], d1Databases: ['DB'], kvNamespaces: ['CONFIG'] });
try {
  const db = await mf.getD1Database('DB');
  await db.exec('CREATE TABLE presentation_state(id TEXT PRIMARY KEY,config_json TEXT NOT NULL,revision TEXT NOT NULL,updated_at INTEGER NOT NULL);');
  await db.exec('CREATE TABLE live_state(id TEXT PRIMARY KEY,json TEXT NOT NULL,updated_at INTEGER NOT NULL);');
  const kv = await mf.getKVNamespace('CONFIG');
  const legacy = { admin_agents: { version: 1, preset: 'old' } };
  await kv.put('admin_panel_layouts', JSON.stringify(legacy));
  const send = async (path, value) => {
    const response = await mf.dispatchFetch(`https://test.local/api/admin/${path}`, value ? {
      method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(value),
    } : {});
    return { status: response.status, body: await response.json() };
  };
  const panels = 'panel-layouts?versioned=1';
  let state = (await send(panels)).body;
  assert.deepEqual(state.layouts, legacy);
  assert.ok(state.revision);
  assert.equal((await send(panels, { layouts: {} })).status, 400);
  async function race(path, first, second) {
    const results = await Promise.all([send(path, first), send(path, second)]);
    assert.deepEqual(results.map(r => r.status).sort(), [200, 409]);
    assert.equal(results.find(r => r.status === 409).body.error, 'presentation_conflict');
    const winner = results.find(r => r.status === 200).body;
    assert.notEqual(winner.revision, first.revision);
    assert.deepEqual((await send(path)).body, winner);
    return winner;
  }
  for (let round = 0; round < 2; round++) {
    const change = preset => ({ revision: state.revision, layouts: { ...legacy, admin_ai: { version: 1, preset } } });
    state = await race(panels, change('a'), change('b'));
    assert.equal((await send('panel-layouts', { layouts: {} })).status, 409);
    await kv.put('admin_panel_layouts', '{}'); // lagging KV cannot revert SQL
    assert.deepEqual((await send('panel-layouts')).body, { layouts: state.layouts });
  }
  const base = (await send('presentation')).body;
  const change = headCode => {
    const copy = structuredClone(base);
    copy.config.pages.monitor.headCode = headCode;
    return copy;
  };
  await race('presentation', change('a'), change('b'));
  assert.deepEqual((await send(panels)).body, state);
  console.log('PASS theme D1 legacy import, atomic create/update, stale writer and public-page races');
} finally { await mf.dispose(); }
