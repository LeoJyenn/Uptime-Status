import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { test } from 'node:test';

const require = createRequire(new URL('../../frontend/package.json', import.meta.url));
const { transformSync } = require('esbuild');
const source = file => readFileSync(`frontend/src/admin/agents/${file}`, 'utf8');
function load(file, mocks = {}) {
  const module = { exports: {} };
  const { code } = transformSync(source(file), { format: 'cjs', loader: 'ts' });
  Function('require', 'module', 'exports', code)(key => mocks[key], module, module.exports);
  return module.exports;
}
const model = load('keepalive.ts');
const initial = { enabled: false, mode: 'smart', target_centi: 30, duration_secs: 0, resume: false };
const config = { ...initial, enabled: true, target_centi: 57, mode: 'fixed', duration_secs: 1800, resume: true };
const report = { config: initial, capacity_centi: 400, natural_centi: 13, extra_centi: 0, running: false, error: null, expires_at: null, revision: null };
const remote = { allowed: true, reported: report, reported_at: 100, desired_revision: null, desired: null };
const pending = { ...remote, desired_revision: 'a', desired: config };
const running = { ...pending, reported: { ...report, config, running: true, revision: 'a', extra_centi: 45 } };
const state = (data, edit = null) => model.keepaliveState(data, edit, 100);

test('keepalive uses only a range slider, real reports and supported durations', () => {
  const card = source('AgentKeepaliveCard.tsx');
  assert.equal(card.match(/type="range"/g).length, 1);
  assert.doesNotMatch(card, /type="number"|NumberInput|Stepper/);
  assert.match(card, /max=\{report.capacity_centi\}/);
  assert.match(card, /report.natural_centi \+ report.extra_centi/);
  assert.match(source('AgentCommandsDialog.tsx'), /includes\('cpu_keepalive_v1'\)/);
  assert.deepEqual(model.KEEPALIVE_DURATIONS, [0, 1800, 3600, 21600]);
  assert.deepEqual(state(null).config, initial);
  assert.equal(state({ ...remote, reported: null }).status, 'waiting');
  assert.equal(state(remote).status, 'off');
  assert.equal(state(running).status, 'running');
  const status = patch => state({ ...running, reported: { ...running.reported, ...patch } }).status;
  assert.equal(status({ error: 'keepalive_expired' }), 'expired');
  assert.equal(status({ expires_at: 100 }), 'expired');
  assert.equal(status({ error: 'keepalive_storage_error' }), 'error');
  assert.equal(status({ config: { ...initial, enabled: true }, natural_centi: 31, extra_centi: 0 }), 'satisfied');
  assert.equal(status({ config: initial, running: false }), 'off', 'an acknowledged stop must not resurrect the old desired config');
});

test('polls preserve drafts and observed values; pending starts allow only an explicit stop', () => {
  const draft = { config, revision: null };
  const updated = state({ ...remote, reported: { ...report, natural_centi: 37 } }, draft);
  assert.equal(updated.config, config);
  assert.equal(updated.report.natural_centi, 37);
  assert.equal(updated.report.extra_centi, 0);
  assert.equal(state(pending, draft).conflict, true);
  assert.equal(state(pending, draft).submission, null);
  assert.equal(state(pending).status, 'pending');
  const stale = { ...pending, start_expired: true };
  assert.equal(state(stale).pending, false);
  assert.equal(state(stale).status, 'off');
  assert.deepEqual(state(stale).submission, config);
  assert.equal(state(stale, { revision: 'a', config: initial }).stopping, true);
  assert.equal(state(pending, { revision: 'a', config: { ...config, target_centi: 90 } }).submission, null);
  assert.deepEqual(state(pending, { revision: 'a', config: initial }).submission, { ...config, enabled: false, resume: false });
  const reduced = { ...remote, reported: { ...report, capacity_centi: 20 } };
  assert.equal(state(reduced).config.target_centi, 20);
  assert.equal(state(reduced, draft).submission, null);
});

test('machine endpoint passes the exact expected revision and config with no request caching', async () => {
  const calls = [];
  const { agentsApi } = load('api.ts', { '../../api/client': { requestJson: (...args) => calls.push(args) } });
  const { signal } = new AbortController();
  await agentsApi.keepalive('a/b', signal);
  await agentsApi.saveKeepalive('a/b', config, null, signal);
  await agentsApi.saveKeepalive('a/b', initial, 'a', signal);
  for (const [path, options] of calls) {
    assert.equal(path, '/api/admin/agents/a%2Fb/keepalive');
    assert.equal(options.signal, signal);
  }
  assert.equal(calls[0][1].cache, 'no-store');
  assert.equal(calls[1][1].method, 'PUT');
  assert.deepEqual(JSON.parse(calls[1][1].body), { config, expected_revision: null });
  assert.deepEqual(JSON.parse(calls[2][1].body), { config: initial, expected_revision: 'a' });
});

test('a slow GET cannot undo a write; offline can queue a stop but cannot start', async () => {
  const slots = [], writes = [];
  let index, read = remote, signal;
  const { useAgentKeepalive } = load('useAgentKeepalive.ts', {
    './keepalive': model,
    '@/api/useApiErrorMessage': { useApiErrorMessage: () => String },
    '@/components/status-page/useRefreshTimer': { useRefreshTimer() {} },
    react: {
      useCallback: f => f, useEffect() {}, useRef: value => slots[index++] ??= { current: value },
      useState(value) {
        const i = index++;
        if (!(i in slots)) slots[i] = value;
        return [slots[i], next => { slots[i] = next; }];
      },
    },
    './api': { agentsApi: {
      keepalive: (_, s) => { signal = s; return read; },
      saveKeepalive: async (_, config, expected) => {
        writes.push({ config, expected });
        return { ok: true, revision: writes.length === 1 ? 'a' : 'b' };
      },
    } },
  });
  function render(online = true, commands = true) {
    index = 0;
    return useAgentKeepalive('id', commands, online);
  }
  await render().refresh();
  render().update(config);
  assert.equal(render().canSave, true);
  await render(false).save();
  await render(true, false).save();
  assert.equal(writes.length, 0);
  let finish;
  read = new Promise(resolve => { finish = resolve; });
  const oldPoll = render().refresh();
  await Promise.all([render().save(), render().save()]);
  assert.equal(signal.aborted, true);
  finish(remote);
  await oldPoll;
  assert.equal(render().status, 'pending');
  assert.deepEqual(writes, [{ config, expected: null }]);
  render(false).update({ enabled: false });
  assert.equal(render(false).canSave, true);
  await render(false).save();
  assert.equal(writes[1].expected, 'a');
  assert.equal(writes[1].config.enabled, false);
  assert.equal(render().canSave, false);
});
