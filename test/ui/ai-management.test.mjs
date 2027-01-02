import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { test } from 'node:test';

const require = createRequire(import.meta.url);
const esbuild = require('../../frontend/node_modules/esbuild');
const React = { createElement: (type, props, ...children) => ({ type, props: { ...props, children } }) };
const components = new Proxy({}, { get: (_, key) => key });
const text = node => typeof node === 'string' || typeof node === 'number' ? String(node) : (node?.props?.children ?? []).flat(Infinity).map(text).join('');
const all = (node, predicate) => !node || typeof node !== 'object' ? [] : [...(predicate(node) ? [node] : []), ...(node.props?.children ?? []).flat(Infinity).flatMap(child => all(child, predicate))];
const find = (tree, predicate) => all(tree, predicate)[0];
const byName = (tree, name) => find(tree, node => node.props.name === name);
const button = (tree, label) => find(tree, node => node.type === 'Button' && text(node) === label);
const tick = () => new Promise(resolve => setImmediate(resolve));
const expand = node => !node || typeof node !== 'object' ? node : typeof node.type === 'function' ? expand(node.type(node.props)) : ({ ...node, props: { ...node.props, children: (node.props?.children ?? []).flat(Infinity).map(expand) } });
const submit = render => find(render(), node => node.type === 'form').props.onSubmit({ preventDefault() {} });
const assertInheritsMonitoring = input => { for (const key of ['intervalSec', 'enabled', 'isPublic', 'confirmMonitoringMigration']) assert.equal(Object.hasOwn(input, key), false, `${key} belongs to the channel, not model writes`); };
class ApiError extends Error { constructor(code, status = 400) { super(code); this.code = code; this.status = status; } }

function load(file, modules) {
  const code = esbuild.transformSync(readFileSync(file.startsWith('frontend/') ? file : `frontend/src/admin/ai/${file}`, 'utf8'), { loader: file.endsWith('.tsx') ? 'tsx' : 'ts', format: 'cjs', jsx: 'transform' }).code;
  const module = { exports: {} };
  Function('require', 'module', 'exports', 'React', code)(id => modules[id] ?? components, module, module.exports, React);
  return module.exports;
}
function harness(file, name, props, api, extra = {}) {
  let cursor = 0;
  const slots = [];
  const effects = [];
  const status = load('frontend/src/components/ai/status.ts', {});
  const performance = load('frontend/src/components/ai/performance.ts', {});
  const aiCheck = load('frontend/../shared/ai-check.ts', {});
  const aiCost = load('frontend/../shared/ai-cost.ts', {});
  const presentation = load('presentation.ts', { '@/components/ai/status': status });
  const request = load('frontend/../shared/ai-request.ts', { './ai-check': aiCheck });
  const modelForm = load('model-form.ts', {
    '../../../../shared/ai-check': aiCheck,
    '../../../../shared/ai-cost': aiCost,
    '../../../../shared/ai-request': request,
  });
  const Component = load(file, {
    react: { useState: initial => { const i = cursor++; if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial; return [slots[i], value => { slots[i] = typeof value === 'function' ? value(slots[i]) : value; }]; }, useRef: initial => { const i = cursor++; return slots[i] ??= { current: initial }; }, useId: () => `fixture-${cursor++}`, useMemo: fn => fn(), useEffect: (fn, deps) => { const i=cursor++; if (!slots[i] || deps?.some((value,index)=>value!==slots[i][index])) { slots[i]=deps; effects.push(fn); } } },
    'use-intl': { useTranslations: ns => Object.assign((key, values) => { extra.messages?.push({ ns, key, values }); return `${ns}.${key}`; }, { has: () => true }), useFormatter: () => ({ dateTime: () => 'fixture time', number: value => String(value), relativeTime: () => 'fixture relative time' }) },
    '@/api/errors': { ApiError, isRetryableApiError: () => false },
    '../../../../shared/ai-check': aiCheck,
    '../../../../shared/ai-cost': aiCost,
    '../../../../shared/ai-request': request,
    '../settings/presentation-api': { usePresentation:()=>({data:{config:{aiEnabled:true,aiOnMonitorPage:true}}}) },
    '../../../../shared/ai-probe': { AI_PROTOCOLS: ['openai', 'openai_responses', 'anthropic', 'gemini'] },
    './api': { aiApi: { channel:async()=>({channel:{...channel,headers:{}}}),...api }, useAiData:()=>extra.swr?.(), useRemoteModels:()=>({}) }, './useAiError': { useAiError: () => error => error.code },
    './presentation': presentation,
    './model-form': modelForm,
    './performance': performance,
    '@/components/ai/performance': performance,
    '@/components/ai/status': status,
    '../../../../shared/ai-management': { hasScheduledAiCheck: model => Boolean(model.live?.checkedAt) },
    '@/hooks/useTimeAgo': { useTimeAgo: () => () => 'fixture time ago' },
    '@/components/ui/ToastHost': { toast: { success() {}, error() {} } },
    clsx: (...values) => values.filter(Boolean).join(' '),
    ...extra,
  })[name];
  return () => { cursor = 0; const tree=Component(props); for(const effect of effects.splice(0)) effect(); return tree; };
}
const channel = { id: 'channel', name: 'Channel', baseUrl: 'https://api.example.com/v1', protocol: 'openai', hasApiKey: true, headerNames: [], notificationChannelIds: [], notificationEnabled: true, intervalSec: 300, enabled: true, isPublic: false, revision: 'c1' };
const model = { id: 'model', channelId: channel.id, name: 'Model', modelId: 'example-model', intervalSec: 300, timeoutMs: 30000, enabled: true, isPublic: false, revision: 'm1' };
const live = { checkedAt: 100, outcome: 'ok', freshness: 'current', skipReason: null, latencyMs: 20, total: 2, ok: 1, availabilityPct: 50 };

test('editing preserves the encrypted key unless replacement is selected; failures keep the draft', async () => {
  const writes = [], saved = [];
  let fail = true;
  const render = harness('AiEditors.tsx', 'ChannelEditor', { channel, onClose() {}, onSaved: value => saved.push(value) }, {
    updateChannel: async (id, value) => { writes.push({ id, value }); if (fail) throw new ApiError('ai_storage_unavailable', 503); return { channel: { ...channel, ...value, revision: 'c2' } }; },
  });
  assert.equal(byName(render(), 'apiKey'), undefined);
  byName(render(), 'name').props.onValueChange('Edited');
  await find(render(), node => node.type === 'form').props.onSubmit({ preventDefault() {} });
  assert.equal(Object.hasOwn(writes[0].value, 'apiKey'), false);
  assert.equal(byName(render(), 'name').props.value, 'Edited');
  assert.equal(saved.length, 0);
  fail = false;
  await find(render(), node => node.type === 'form').props.onSubmit({ preventDefault() {} });
  assert.equal(saved[0].revision, 'c2');
  find(render(), node => node.type === 'Switch').props.onValueChange(true);
  byName(render(), 'apiKey').props.onValueChange('fixture-replacement');
  await find(render(), node => node.type === 'form').props.onSubmit({ preventDefault() {} });
  assert.equal(writes[2].value.apiKey, 'fixture-replacement');
  assert.equal(byName(render(), 'apiKey').props.value, '');
});

test('model checks require explicit paid confirmation and allow retry after a failed request', async () => {
  let checks = 0, fail = true;
  const resource = { data: { channels: [channel], models: [model] }, mutate: async () => {}, error: null, isValidating: false };
  const render = harness('AiPage.tsx', 'AiPage', {}, {
    list() {}, checkModel: async () => { checks++; if (fail) throw new ApiError('ai_storage_unavailable', 503); return { result: { kind: 'model', outcome: 'ok', revision: 'm1', channelRevision: 'c1', checkedAt: 1, statusCode: 200, latencyMs: 10 } }; },
  }, {
    swr: () => resource,
    'react-router': { useNavigate: () => () => {}, useParams: () => ({ channelId: channel.id }), useSearchParams:()=>[new URLSearchParams(),()=>{}], Link: 'Link' },
    '../useConsoleData': { useConsoleRefreshInterval: () => 60000 },
    '../settings/panel-layouts-api': { usePanelLayout: () => ({
      version: 1,
      preset: 'default',
      list: { blocks: [
        { id: 'ai_stats', type: 'ai_stats', visible: true, collapsed: false },
        { id: 'ai_channels', type: 'ai_channels', visible: true, collapsed: false },
        { id: 'ai_models_table', type: 'ai_models_table', visible: true, collapsed: false },
      ] },
    }) },
    '@/config/preview-draft': { usePreviewInteraction: () => ({
      isPreview: false, kind: null, draft: null, selectedBlockId: null, hoveredBlockId: null, selectBlock() {},
    }) },
    '@/lib/page-layout': { normalizePageLayout: (_, layout) => layout, isCustomBlockType: () => false },
  });
  find(render(), node => node.type === 'AiModelList').props.onCheck(model);
  assert.equal(checks, 0);
  button(render(), 'admin.ai.confirmPaid').props.onPress();
  await tick();
  assert.equal(checks, 1);
  assert.ok(button(render(), 'admin.ai.confirmPaid'), 'confirmation remains open after failure');
  fail = false;
  button(render(), 'admin.ai.confirmPaid').props.onPress();
  await tick();
  assert.equal(checks, 2);
  assert.equal(button(render(), 'admin.ai.confirmPaid'), undefined);
});

test('channel protocol selection is saved and reloaded without replacing the key or URL', async () => {
  const writes = [];
  const render = harness('AiEditors.tsx', 'ChannelEditor', { channel, onClose() {}, onSaved() {} }, {
    updateChannel: async (_, input) => { writes.push(input); throw new ApiError('revision_conflict', 409); },
    channel: async () => ({ channel: { ...channel, protocol: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta', revision: 'c2' } }),
  });
  const select = () => find(render(),node=>typeof node.type==='function' && node.type.name==='ProtocolPicker');
  assert.equal(select().props.value, 'openai');
  select().props.onChange('anthropic');
  assert.equal(byName(render(), 'baseUrl').props.placeholder, 'https://api.anthropic.com/v1');
  assert.equal(byName(render(), 'baseUrl').props.value, channel.baseUrl);
  await find(render(), node => node.type === 'form').props.onSubmit({ preventDefault() {} });
  assert.equal(writes[0].protocol, 'anthropic');
  assert.equal(Object.hasOwn(writes[0], 'apiKey'), false);
  find(render(), node => typeof node.type === 'function' && node.type.name === 'FormError').props.reload();
  await tick();
  assert.equal(select().props.value, 'gemini');
  assert.equal(byName(render(), 'baseUrl').props.value, 'https://generativelanguage.googleapis.com/v1beta');
});

test('Gemini model forms constrain resource paths without limiting other protocols', () => {
  for (const protocol of ['openai', 'openai_responses', 'anthropic', 'gemini']) {
    const render = harness('AiEditors.tsx', 'ModelEditor', { channel: { ...channel, protocol }, model: null, onClose() {}, onSaved() {} }, {}, { swr: () => ({ data: { channels: [] } }) });
    const field = byName(render(), 'modelId');
    assert.equal(field.props.description, `admin.ai.${protocol === 'gemini' ? 'geminiModelIdHint' : 'modelIdHint'}`);
    assert.equal(Boolean(field.props.pattern), protocol === 'gemini');
  }
});

test('custom headers are replaced explicitly; request options are included in model writes', async () => {
  const writes = [];
  const render = harness('AiEditors.tsx', 'ChannelEditor', { channel: { ...channel, headerNames: ['x-client'] }, onClose() {}, onSaved() {} }, {
    updateChannel: async (_, input) => { writes.push(input); return { channel: { ...channel, ...input } }; },
  });
  render(); await tick();
  find(render(),node=>node.type==='HeadersEditor').props.onChange('{"X-Client":"private-fixture"}',true);
  await find(render(), node => node.type === 'form').props.onSubmit({ preventDefault() {} });
  assert.equal(writes[0].headers['x-client'], 'private-fixture');
  assert.equal(Object.hasOwn(writes[0], 'apiKey'), false);
  const modelWrites = [];
  const renderModel = harness('AiEditors.tsx', 'ModelEditor', { channel, model, onClose() {}, onSaved() {} }, { updateModel: async (_, input) => { modelWrites.push(input); return { model: { ...model, ...input } }; } }, { swr: () => ({ data: { channels: [] } }) });
  byName(renderModel(), 'prompt').props.onValueChange('Return READY.');
  byName(renderModel(), 'maxOutputTokens').props.onValueChange('256');
  byName(renderModel(), 'expectedText').props.onValueChange('READY');
  await find(renderModel(), node => node.type === 'form').props.onSubmit({ preventDefault() {} });
  assert.deepEqual(modelWrites[0].request, { prompt: 'Return READY.', maxOutputTokens: 256, expectedText: 'READY' });
});

test('a failed AI feature update leaves confirmed settings and the cache unchanged', async () => {
  let state = { config: { aiEnabled: false, aiOnMonitorPage: true }, revision:'p1' }, cache=state;
  let fail = true;
  const {updatePresentation}=load('frontend/src/admin/settings/presentation-api.ts', {
    '@/api/errors':{ApiError}, '@/api/client':{requestJson:async(_,init)=>{if(!init)return state;if(fail)throw new ApiError('storage_unavailable',503);state=JSON.parse(init.body);return state;}},
    swr:{mutate:async(_,next)=>{cache=next;}},
  });
  await assert.rejects(updatePresentation(config=>({...config,aiEnabled:true})),{code:'storage_unavailable'});
  assert.equal(state.config.aiEnabled,false); assert.equal(cache.config.aiEnabled,false);
  fail = false;
  await updatePresentation(config=>({...config,aiEnabled:true})); assert.equal(state.config.aiEnabled,true);assert.equal(cache.config.aiEnabled,true);
});

test('the API sends revisions, explicit payment confirmation and encoded IDs', async () => {
  const calls = [];
  const { aiApi } = load('api.ts', { '@/api/client': { requestJson: async (path, init) => { calls.push({ path, ...init }); return {}; } } });
  await aiApi.updateChannel('channel/id', { name: 'Channel', baseUrl: channel.baseUrl, protocol: 'openai', revision: 'c1' });
  assert.equal(calls[0].path, '/api/admin/ai/channels/channel%2Fid');
  assert.equal(Object.hasOwn(JSON.parse(calls[0].body), 'apiKey'), false);
  await aiApi.checkModel(model, channel);
  assert.deepEqual(JSON.parse(calls[1].body), { revision: 'm1', channelRevision: 'c1', confirmPaid: true });
  await aiApi.remove('channels', channel.id, channel.revision);
  assert.equal(calls[2].method, 'DELETE');
  assert.deepEqual(JSON.parse(calls[2].body), { revision: 'c1' });
});

test('skipped, stale and changed checks never appear as successful or failed checks', () => {
  const { aiStatusKey } = load('frontend/src/components/ai/status.ts', {});
  assert.equal(aiStatusKey(live), 'up');
  assert.equal(aiStatusKey({ ...live, outcome: 'authentication_failed' }), 'down');
  for (const freshness of ['paused', 'never_checked', 'stale', 'configuration_changed']) assert.equal(aiStatusKey({ ...live, freshness }), 'unknown');
  for (const skipReason of ['budget_exhausted', 'credential_unavailable', 'channel_backoff', 'runtime_unavailable']) assert.equal(aiStatusKey({ ...live, skipReason }), 'unknown');
});

test('AI failure time survives retries, history rotation and skipped checks until recovery', () => {
  const { aiLive, aiEntry, recordAiObservation } = load('frontend/../shared/ai-runtime.ts', {
    './ai-check': load('frontend/../shared/ai-check.ts', {}), './ai-failure': load('frontend/../shared/ai-failure.ts', {}),
  });
  const model = { revision: 'm', enabled: true, intervalSec: 300 };
  let entry = aiEntry(model, 'c');
  const observe = (checkedAt, outcome) => recordAiObservation(entry, {
    checkedAt, outcome, latencyMs: 1, runId: String(checkedAt),
  }, 300, 1);
  observe(100, 'ok');
  observe(400, 'timeout');
  observe(1600, 'permission_denied');
  const legacy = () => {
    const { failureSince, failureSinceEstimated, lastSuccessAt, ...old } = entry;
    return aiLive(model, 'c', old, old.checkedAt);
  };
  assert.equal(legacy().failureSince, 400);
  assert.equal(legacy().lastSuccessAt, 100);
  for (let i = 1; i <= 65; i++) observe(1600 + i * 300, 'timeout');
  assert.equal(entry.recent.length, 60);
  assert.equal(legacy().failureSince, entry.recent[0].checkedAt);
  assert.equal(legacy().failureSinceEstimated, true);
  assert.equal(legacy().lastSuccessAt, null);
  entry = aiEntry(model, 'c', { ...entry, skipReason: 'channel_backoff' });
  const view = aiLive(model, 'c', entry, 22000);
  assert.equal(view.failureSince, 400);
  assert.equal(view.failureSinceEstimated, false);
  assert.equal(view.lastSuccessAt, 100);
  assert.equal(aiEntry(model, 'changed', entry).failureSince, null);
  assert.equal(aiEntry(model, 'changed', entry).lastSuccessAt, null);
  observe(22500, 'ok');
  assert.equal(entry.failureSince, null);
  assert.equal(entry.lastSuccessAt, 22500);
  observe(22800, 'timeout');
  assert.equal(entry.failureSince, 22800);
});

test('model failures follow the configured interval unless a provider requests a longer wait', () => {
  const { aiBackoff, aiEntry, aiLive, aiRetryScope, recordAiObservation } = load('frontend/../shared/ai-runtime.ts', { './ai-check': load('frontend/../shared/ai-check.ts', {}), './ai-failure': load('frontend/../shared/ai-failure.ts', {}) });
  const checkedAt = 1700000000;
  for (const intervalSec of [60, 300, 7200]) {
    const model = { revision: 'm', enabled: true, intervalSec };
    for (const outcome of ['authentication_failed', 'permission_denied', 'quota_exhausted']) {
      const entry = aiEntry(model, 'c');
      recordAiObservation(entry, { checkedAt, outcome, runId: 'r', latencyMs: 1 }, intervalSec, 1);
      assert.equal(aiBackoff(outcome, intervalSec), 0);
      assert.equal(aiRetryScope(outcome), 'model');
      assert.equal(entry.nextCheckAt, checkedAt + intervalSec);
      assert.equal(aiLive(model, 'c', entry, checkedAt + 2 * intervalSec + 1).freshness, 'stale');
      assert.equal(aiBackoff(outcome, intervalSec, 1200), Math.max(intervalSec, 1200));
    }
    for (const outcome of ['rate_limited', 'rate_limit_or_quota']) {
      assert.equal(aiRetryScope(outcome), 'channel');
      assert.equal(aiBackoff(outcome, intervalSec), Math.max(intervalSec, 900));
      assert.equal(aiBackoff(outcome, intervalSec, 3600), Math.max(intervalSec, 3600));
    }
  }
});

test('scheduled backoff keeps the actual failure label until one interval after the planned retry', () => {
  const { aiEntry, aiLive } = load('frontend/../shared/ai-runtime.ts', { './ai-check': load('frontend/../shared/ai-check.ts', {}), './ai-failure': load('frontend/../shared/ai-failure.ts', {}) });
  const { aiLiveLabelKey, aiStatusKey } = load('frontend/src/components/ai/status.ts', {});
  const model = { revision: 'm', enabled: true, intervalSec: 300 };
  const checkedAt = 1700000000;
  for (const [outcome, delay] of [['permission_denied', 3600], ['authentication_failed', 3600],
    ['quota_exhausted', 3600], ['rate_limited', 900], ['rate_limit_or_quota', 7200]]) {
    const entry = { ...aiEntry(model, 'c'), checkedAt, outcome, nextCheckAt: checkedAt + delay };
    const at = seconds => aiLive(model, 'c', entry, checkedAt + seconds);
    for (const seconds of [601, delay, delay + 300]) {
      const result = at(seconds);
      assert.equal(aiLiveLabelKey(result), `outcomes.${outcome}`);
      assert.equal(aiStatusKey(result), 'down');
      assert.equal(result.checkedAt, checkedAt);
      assert.equal(result.nextCheckAt, checkedAt + delay);
    }
    assert.equal(aiLiveLabelKey(at(delay + 301)), 'freshness.stale');
    assert.equal(aiStatusKey(at(delay + 301)), 'unknown');
  }
  const entry = { ...aiEntry(model, 'c'), checkedAt, outcome: 'ok', nextCheckAt: checkedAt + 3600 };
  assert.equal(aiLive(model, 'c', entry, checkedAt + 600).freshness, 'current');
  assert.equal(aiLive(model, 'c', entry, checkedAt + 601).freshness, 'stale');
  const skipped = { ...entry, outcome: 'permission_denied', skipReason: 'channel_backoff' };
  assert.equal(aiLiveLabelKey(aiLive(model, 'c', skipped, checkedAt + 601)), 'skips.channel_backoff');
});

test('public model search and filters use scheduled model state', () => {
  const { aiStatusKey } = load('frontend/src/components/ai/status.ts', {});
  const { filterAiModels } = load('frontend/src/components/status-page/AiModels.tsx', { react: { memo: fn => fn }, '@/components/ai/status': { aiStatusKey } });
  const rows = [{ id: 'one', name: 'Primary Chat', live }, { id: 'two', name: 'Backup Chat', live: { ...live, outcome: 'timeout' } }, { id: 'three', name: 'Delayed Chat', live: { ...live, skipReason: 'budget_exhausted' } }].map(row=>({...row,channel:{id:'c',name:'Provider'}}));
  assert.deepEqual(filterAiModels(rows, ' primary ', 'up').map(row => row.id), ['one']);
  assert.deepEqual(filterAiModels(rows, 'chat', 'down').map(row => row.id), ['two']);
  assert.equal(filterAiModels(rows, '', 'all').length, 3);
  assert.equal(filterAiModels(rows, '', 'up', true).length, 0);
});

test('editing a channel preserves its existing notification selection', async () => {
  const writes = [];
  const render = harness('AiEditors.tsx', 'ChannelEditor', { channel: { ...channel, notificationChannelIds: ['alerts'] }, onClose() {}, onSaved() {} }, {
    updateChannel: async (_, input) => { writes.push(input); return { channel: { ...channel, ...input } }; },
  });
  await find(render(), node => node.type === 'form').props.onSubmit({ preventDefault() {} });
  assert.deepEqual(writes[0].notificationChannelIds, ['alerts']);
  assert.equal(writes[0].revision, channel.revision);
});

test('history keeps exact day counts separate from sampled details and hides revoked data', () => {
  const resource = { data: { days: [{ date: '2026-11-18', ok: 3, total: 4, availabilityPct: 75, avgLatencyMs: 20 }], points: [{checkedAt:1794956400,outcome:'ok',latencyMs:20,statusCode:200}], sampled: true, detailStatus: 'ready' }, error: null };
  const render = harness('frontend/src/components/ai/AiHistory.tsx', 'AiHistory', { url: () => '/fixture' }, {}, { swr: () => resource });
  assert.ok(text(render()).includes('3 / 4'));
  assert.ok(text(render()).includes('ai.sampled'));
  resource.error = new ApiError('not_found', 404);
  assert.equal(text(render()).includes('3 / 4'), false);
  assert.ok(text(render()).includes('ai.historyHidden'));
});

const queueStatus = { supported: true, bound: true, enabled: false, canEnable: false, schema: 'ready', revision: 'q1', verification: { state: 'never', startedAt: null, expiresAt: null, processedAt: null }, pendingTasks: 0, oldestPendingAt: null, lastEnqueuedAt: null, lastProcessedAt: null, lastError: null, limits: { tasksPerMessage: 10 } };

test('Go never mounts the Worker Queue controls or requests their API', () => {
  const render = harness('frontend/src/admin/settings/CheckQueuePanel.tsx', 'CheckQueuePanel', {}, {}, {
    '@/api/backend': { useBackendCapabilities: () => ({ data: { runtime: 'go' } }) },
    swr: () => { throw new Error('Queue status must not be requested on Go'); },
  });
  assert.equal(render(), null);
});

test('a probe acceptance is not verification; failed enablement preserves confirmed state', async () => {
  const writes = [];
  const resource = { data: structuredClone(queueStatus), error: null, mutate: async value => { if (value) resource.data = value; } };
  let fail = true;
  const api = {
    status() {},
    probe: async input => { writes.push(['probe', input]); return { ...resource.data, revision: 'q2', verification: { ...resource.data.verification, state: 'pending', expiresAt: Math.floor(Date.now() / 1000) + 120 } }; },
    update: async input => { writes.push(['update', input]); if (fail) throw new ApiError('storage_unavailable', 503); return { ...resource.data, enabled: input.enabled, revision: 'q4' }; },
  };
  const render = harness('frontend/src/admin/settings/CheckQueuePanel.tsx', 'WorkerCheckQueue', {}, {}, {
    './check-queue-api': { checkQueueApi: api }, swr: () => resource,
    '@/api/useApiErrorMessage': { useApiErrorMessage: () => error => error.code },
  });
  const toggle = () => find(render(), node => node.type === 'Switch');
  assert.equal(toggle().props.isDisabled, true);
  button(render(), 'admin.checkQueue.probe').props.onPress();
  await tick();
  assert.equal(resource.data.verification.state, 'pending');
  assert.equal(toggle().props.isDisabled, true);
  assert.deepEqual(writes, [['probe', { revision: 'q1' }]]);
  resource.data = { ...resource.data, revision: 'q3', verification: { ...resource.data.verification, state: 'passed', processedAt: 1 } };
  assert.equal(toggle().props.isDisabled, true, 'expired verification cannot enable batching');
  resource.data.canEnable = true;
  assert.equal(toggle().props.isDisabled, false);
  toggle().props.onValueChange(true);
  await tick();
  assert.equal(toggle().props.isSelected, false);
  assert.ok(text(render()).includes('admin.checkQueue.errors.storage_unavailable'));
  fail = false;
  toggle().props.onValueChange(true);
  await tick();
  assert.equal(toggle().props.isSelected, true);
  assert.deepEqual(writes[2], ['update', { revision: 'q3', enabled: true }]);
  resource.error = new ApiError('unauthorized', 401);
  assert.equal(toggle(), undefined);
});

test('Queue API sends only current revision and explicit enablement', async () => {
  const writes = [];
  const { checkQueueApi } = load('frontend/src/admin/settings/check-queue-api.ts', { '@/api/client': { requestJson: async (path, init) => { writes.push({ path, ...init }); return {}; } } });
  await checkQueueApi.probe({ revision: 'q1' });
  assert.equal(writes[0].path, '/api/admin/check-queue/probe');
  assert.deepEqual(JSON.parse(writes[0].body), { revision: 'q1' });
  await checkQueueApi.update({ revision: 'q2', enabled: false });
  assert.equal(writes[1].method, 'PUT');
  assert.deepEqual(JSON.parse(writes[1].body), { revision: 'q2', enabled: false });
});

test('specialized AI check serialization strips incompatible fields and enforces protocol support', () => {
  const aiCheck = load('frontend/../shared/ai-check.ts', {});
  const aiCost = load('frontend/../shared/ai-cost.ts', {});
  const request = load('frontend/../shared/ai-request.ts', { './ai-check': aiCheck });
  const form = load('model-form.ts', {
    '../../../../shared/ai-check': aiCheck,
    '../../../../shared/ai-cost': aiCost,
    '../../../../shared/ai-request': request,
  });

  const base = {
    checkType: 'chat',
    stream: true,
    prompt: 'Ping',
    maxOutputTokens: '64',
    expectedText: 'OK',
    customBody: '{"temperature":0.2}',
    dimensions: '1536',
    toolName: 'get_weather',
    toolDescription: 'Weather lookup',
    toolParameters: JSON.stringify(form.EXAMPLE_TOOL_PARAMETERS),
    jsonSchema: JSON.stringify(form.EXAMPLE_JSON_SCHEMA),
  };

  const embOk = form.buildAiModelRequest({ ...base, checkType: 'embeddings' }, 'openai');
  assert.equal(embOk.ok, true);
  assert.deepEqual(embOk.request, { prompt: 'Ping', maxOutputTokens: 64, expectedText: '', checkType: 'embeddings', embeddings: { dimensions: 1536 } });

  const embUnsupported = form.buildAiModelRequest({ ...base, checkType: 'embeddings' }, 'anthropic');
  assert.deepEqual(embUnsupported, { ok: false, errorKey: 'errors.unsupported_ai_check' });

  const toolOk = form.buildAiModelRequest({ ...base, checkType: 'tool_calling' }, 'anthropic');
  assert.equal(toolOk.ok, true);
  assert.equal(toolOk.request.expectedText, '');
  assert.equal(Object.hasOwn(toolOk.request, 'body'), false);
  assert.equal(toolOk.request.stream, true);
  assert.equal(toolOk.request.tool.name, 'get_weather');

  const schemaOk = form.buildAiModelRequest({ ...base, checkType: 'json_schema' }, 'gemini');
  assert.equal(schemaOk.ok, true);
  assert.equal(Object.hasOwn(schemaOk.request, 'body'), false);
  assert.equal(schemaOk.request.jsonSchema.type, 'object');

  assert.equal(form.formatMonthlyCostUsd(null), null);
  assert.equal(form.formatMonthlyCostUsd(0), '$0.00');
  assert.equal(form.formatMonthlyCostUsd(0.00005), '<$0.0001');
  assert.equal(form.formatMonthlyCostUsd(0.0042), '$0.0042');
  assert.equal(form.formatMonthlyCostUsd(1.234), '$1.23');
});

test('streaming performance helpers format TTFT/TPS and aggregate successful checks', () => {
  const perf = load('frontend/src/components/ai/performance.ts', {});
  assert.equal(perf.effectiveCheckType({ request: { checkType: 'tool_calling' } }), 'tool_calling');
  assert.equal(perf.effectiveStream({ checkType: 'embeddings', stream: true }), false);
  assert.equal(perf.effectiveStream({ checkType: 'chat', stream: true }), true);
  assert.equal(perf.formatTtftMs(321.6), '322');
  assert.equal(perf.formatTpsValue(48.24), '48.2');
  assert.equal(perf.formatTpsValue(142.6), '143');
  const avg = perf.averagePerformance([
    { outcome: 'ok', ttftMs: 200, tps: 40 },
    { outcome: 'ok', ttftMs: 400, tps: 60 },
    { outcome: 'stream_interrupted', ttftMs: 900, tps: 5 },
  ]);
  assert.deepEqual(avg, { avgTtftMs: 300, avgTps: 50 });
});

test('sync all channels once, cap concurrency and include partial failures in the summary', async () => {
  const { aiApi, syncAllChannels } = load('api.ts', {});
  const channels = Array.from({ length: 7 }, (_, i) => ({ ...channel, id: `${i}`, name: `Channel ${i}` }));
  let active = 0, peak = 0;
  const calls = [];
  aiApi.syncChannel = async target => {
    calls.push(target.id);
    peak = Math.max(peak, ++active);
    await tick();
    active--;
    if (target.id === '2') throw new Error('offline');
    return { result: { added: ['a'], removed: ['b', 'c'] } };
  };
  assert.deepEqual(await syncAllChannels(channels), { added: 6, removed: 12, failed: ['Channel 2'] });
  assert.deepEqual(calls, channels.map(c => c.id));
  assert.ok(peak <= 3);
});


test('channel editor keeps common intervals, custom validation and safe creation defaults', async () => {
  const writes = [];
  const render = harness('AiEditors.tsx', 'ChannelEditor', { channel: null, onClose() {}, onSaved() {} }, {
    createChannel: async input => { writes.push(input); return { channel: { ...channel, ...input } }; },
  });
  assert.equal(byName(render(), 'intervalSec').props.value, '300');
  assert.equal(byName(render(), 'enabled').props.isSelected, true);
  assert.equal(byName(render(), 'isPublic').props.isSelected, false);
  assert.equal(byName(render(), 'intervalSec').props.min, 60);
  assert.equal(byName(render(), 'intervalSec').props.max, 86400);
  assert.equal(byName(render(), 'intervalSec').props.step, 1);
  const presets = all(render(), node => node.type === 'button' && Object.hasOwn(node.props, 'aria-pressed'));
  assert.equal(presets.length, 5);
  for (const [index, seconds] of [60, 300, 900, 1800, 3600].entries()) {
    presets[index].props.onClick();
    assert.equal(byName(render(), 'intervalSec').props.value, String(seconds));
    assert.equal(all(render(), node => node.type === 'button' && node.props['aria-pressed'] === true).length, 1);
  }
  for (const value of ['59', '86401', '60.5', '', 'invalid']) {
    byName(render(), 'intervalSec').props.onValueChange(value);
    await submit(render);
    assert.equal(writes.length, 0, `invalid custom interval ${value}`);
    assert.equal(find(render(), node => typeof node.type === 'function' && node.type.name === 'FormError').props.error, 'admin.ai.invalidChannelInterval');
  }
  for (const value of ['60', '86400', '123']) {
    byName(render(), 'intervalSec').props.onValueChange(value);
    await submit(render);
    assert.equal(writes.at(-1).intervalSec, Number(value));
    assert.equal(writes.at(-1).enabled, true);
    assert.equal(writes.at(-1).isPublic, false);
    assert.equal(Object.hasOwn(writes.at(-1), 'confirmMonitoringMigration'), false);
    assert.equal(Object.hasOwn(writes.at(-1), 'timeoutMs'), false);
  }
});

test('channel monitoring and visibility are independent; totals use every actual model and stop when paused', async () => {
  const writes = [], messages = [];
  const render = harness('AiEditors.tsx', 'ChannelEditor', { channel, models: [model, { ...model, id: 'paused', enabled: false }, { ...model, id: 'other', channelId: 'other' }], onClose() {}, onSaved() {} }, {
    updateChannel: async (_, input) => { writes.push(input); return { channel: { ...channel, ...input } }; },
  }, { messages });
  render();
  assert.deepEqual(messages.filter(message => message.key === 'dailyEstimate').at(-1).values, { count: '576', month: '17280' });
  assert.deepEqual(messages.filter(message => message.key === 'channelEstimateModels').at(-1).values, { count: 2 });
  byName(render(), 'isPublic').props.onValueChange(true);
  byName(render(), 'enabled').props.onValueChange(false);
  assert.equal(byName(render(), 'isPublic').props.isSelected, true, 'pausing never turns visibility off');
  assert.deepEqual(messages.filter(message => message.key === 'dailyEstimate').at(-1).values, { count: '0', month: '0' });
  await submit(render);
  assert.equal(writes[0].enabled, false);
  assert.equal(writes[0].isPublic, true);
  byName(render(), 'enabled').props.onValueChange(true);
  byName(render(), 'isPublic').props.onValueChange(false);
  assert.equal(byName(render(), 'enabled').props.isSelected, true, 'making private never pauses monitoring');
  await submit(render);
  assert.equal(writes[1].enabled, true);
  assert.equal(writes[1].isPublic, false);
  assert.equal(find(render(), node => node.type === 'NotificationPolicyControl').props.enabled, true, 'delivery policy remains an independent channel setting');
  const emptyMessages = [];
  const empty = harness('AiEditors.tsx', 'ChannelEditor', { channel, models: [], onClose() {}, onSaved() {} }, {}, { messages: emptyMessages });
  empty();
  assert.deepEqual(emptyMessages.filter(message => message.key === 'dailyEstimate').at(-1).values, { count: '0', month: '0' });
});

test('mixed legacy settings display all differences and cannot be saved without explicit migration consent', async () => {
  const writes = [], messages = [];
  const legacy = { ...channel, intervalSec: 60, enabled: true, isPublic: true, monitoringMigration: { modelCount: 3, intervals: [60, 120], enabledCount: 2, publicCount: 1 } };
  const render = harness('AiEditors.tsx', 'ChannelEditor', { channel: legacy, onClose() {}, onSaved() {} }, {
    updateChannel: async (_, input) => { writes.push(input); return { channel: { ...legacy, ...input } }; },
    channel: async () => ({ channel: { ...legacy, headers: {} } }),
  }, { messages });
  assert.equal(byName(render(), 'intervalSec').props.value, '120', 'candidate is longest actual interval, not an arbitrary default');
  assert.equal(byName(render(), 'enabled').props.isSelected, false);
  assert.equal(byName(render(), 'isPublic').props.isSelected, false);
  assert.equal(byName(render(), 'confirmMonitoringMigration').props.isSelected, false);
  assert.deepEqual(messages.filter(message => message.key === 'monitoringMigrationIntervals').at(-1).values, { intervals: '60, 120' });
  assert.deepEqual(messages.filter(message => message.key === 'monitoringMigrationEnabled').at(-1).values, { count: 2, total: 3 });
  assert.deepEqual(messages.filter(message => message.key === 'monitoringMigrationPublic').at(-1).values, { count: 1, total: 3 });
  assert.equal(button(expand(render()), 'admin.action.save').props.isDisabled, true);
  byName(render(), 'name').props.onValueChange('Connection-only draft');
  await submit(render);
  assert.equal(writes.length, 0, 'direct form submission must not bypass consent');
  byName(render(), 'confirmMonitoringMigration').props.onValueChange(true);
  assert.equal(button(expand(render()), 'admin.action.save').props.isDisabled, false);
  byName(render(), 'intervalSec').props.onValueChange('900');
  byName(render(), 'enabled').props.onValueChange(true);
  byName(render(), 'isPublic').props.onValueChange(false);
  await submit(render);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].confirmMonitoringMigration, true);
  assert.equal(writes[0].revision, 'c1');
  assert.deepEqual([writes[0].intervalSec, writes[0].enabled, writes[0].isPublic], [900, true, false]);
});


test('revision conflict reload refreshes monitoring candidates and requires migration consent again', async () => {
  const writes = [];
  const legacy = { ...channel, monitoringMigration: { modelCount: 2, intervals: [60, 900], enabledCount: 1, publicCount: 1 } };
  let latest = legacy;
  const render = harness('AiEditors.tsx', 'ChannelEditor', { channel: legacy, onClose() {}, onSaved() {} }, {
    updateChannel: async (_, input) => { writes.push(input); throw new ApiError('revision_conflict', 409); },
    channel: async () => ({ channel: { ...latest, headers: {} } }),
  });
  render(); await tick();
  byName(render(), 'confirmMonitoringMigration').props.onValueChange(true);
  byName(render(), 'isPublic').props.onValueChange(true);
  await submit(render);
  const error = () => find(render(), node => typeof node.type === 'function' && node.type.name === 'FormError');
  assert.equal(error().props.conflict, true);
  latest = { ...channel, revision: 'c2', monitoringMigration: { modelCount: 4, intervals: [300, 1800], enabledCount: 0, publicCount: 0 } };
  await error().props.reload(); await tick();
  assert.equal(byName(render(), 'intervalSec').props.value, '1800');
  assert.equal(byName(render(), 'enabled').props.isSelected, false);
  assert.equal(byName(render(), 'isPublic').props.isSelected, false);
  assert.equal(byName(render(), 'confirmMonitoringMigration').props.isSelected, false);
  await submit(render);
  assert.equal(writes.length, 1);
  byName(render(), 'confirmMonitoringMigration').props.onValueChange(true);
  await submit(render);
  assert.equal(writes[1].revision, 'c2');
  assert.equal(writes[1].confirmMonitoringMigration, true);
});

test('model create, edit and duplicate inherit channel controls without losing requests, pricing or timeout validation', async () => {
  for (const mode of ['create', 'edit', 'duplicate']) {
    const writes = [];
    const source = { ...model, intervalSec: 900, enabled: true, isPublic: true, timeoutMs: 60000, inputPricePerMillion: 1.5, outputPricePerMillion: 2.5 };
    const render = harness('AiEditors.tsx', 'ModelEditor', { channel: { ...channel, intervalSec: 60, enabled: false }, model: mode === 'edit' ? source : null, ...(mode === 'duplicate' ? { template: source } : {}), onClose() {}, onSaved() {} }, {
      createModel: async input => { writes.push(input); return { model: { ...model, ...input } }; },
      updateModel: async (_, input) => { writes.push(input); return { model: { ...model, ...input } }; },
    });
    for (const field of ['intervalSec', 'enabled', 'isPublic']) assert.equal(byName(render(), field), undefined, `${mode} must not have an independent ${field}`);
    assert.equal(all(render(), node => node.type === 'button' && Object.hasOwn(node.props, 'aria-pressed')).length, 0, 'presets live only in the channel editor');
    assert.equal(find(render(), node => typeof node.type === 'function' && node.type.name === 'Section' && node.props.title === 'admin.ai.timeout').props.hint, 'admin.ai.channelMonitoringInherited');
    assert.equal(byName(render(), 'timeoutSec').props.max, 59);
    byName(render(), 'modelId').props.onValueChange('new-model');
    byName(render(), 'timeoutSec').props.onValueChange('60');
    await submit(render);
    assert.equal(writes.length, 0, 'validate against channel interval, not old model interval');
    byName(render(), 'timeoutSec').props.onValueChange('59');
    byName(render(), 'inputPricePerMillion').props.onValueChange('1.5');
    byName(render(), 'outputPricePerMillion').props.onValueChange('2.5');
    byName(render(), 'prompt').props.onValueChange('Return READY.');
    byName(render(), 'maxOutputTokens').props.onValueChange('256');
    byName(render(), 'expectedText').props.onValueChange('READY');
    byName(render(), 'stream').props.onValueChange(true);
    find(render(), node => node.type === 'RequestBodyEditor').props.onChange('{"temperature":0.2}');
    await submit(render);
    assert.equal(writes.length, 1);
    assertInheritsMonitoring(writes[0]);
    assert.equal(writes[0].channelId, channel.id);
    assert.equal(writes[0].timeoutMs, 59000);
    assert.equal(writes[0].inputPricePerMillion, 1.5);
    assert.equal(writes[0].outputPricePerMillion, 2.5);
    assert.deepEqual(writes[0].request, { prompt: 'Return READY.', maxOutputTokens: 256, expectedText: 'READY', stream: true, body: { temperature: 0.2 } });
    assert.equal(mode === 'edit' ? writes[0].revision : undefined, mode === 'edit' ? 'm1' : undefined);
  }
});

test('remote import has no independent monitoring controls and new model payloads always follow the channel', async () => {
  for (const enabled of [true, false]) {
    const writes = [], added = [];
    let closes = 0;
    const currentChannel = { ...channel, intervalSec: 60, enabled, isPublic: true };
    const render = harness('AiImport.tsx', 'ImportModels', { channel: currentChannel, existing: [model], onClose() { closes++; }, onAdded: values => added.push(...values) }, {}, {
      './api': { useRemoteModels: () => ({ data: { models: [{ id: model.modelId }, { id: 'new-model', name: 'New model' }, { id: 'another-model' }] } }), aiApi: { createModel: async input => { writes.push(input); return { model: { ...model, ...input, id: input.modelId } }; } } },
    });
    assert.equal(all(render(), node => node.type === 'Switch').length, 0);
    for (const name of ['intervalSec', 'enabled', 'isPublic']) assert.equal(byName(render(), name), undefined);
    assert.equal(all(render(), node => node.props.role === 'group' && node.props['aria-label'] === 'admin.ai.intervalPresets').length, 0);
    assert.ok(text(render()).includes('admin.ai.channelMonitoringInherited'));
    find(render(), node => node.type === 'Checkbox' && node.props['aria-label'] === 'new-model').props.onValueChange(true);
    find(render(), node => node.type === 'Checkbox' && node.props['aria-label'] === 'another-model').props.onValueChange(true);
    button(render(), 'admin.ai.importSubmit').props.onPress();
    await tick();
    assert.equal(writes.length, 2);
    for (const write of writes) {
      assertInheritsMonitoring(write);
      assert.equal(write.timeoutMs, 30000);
      assert.equal(write.channelId, channel.id);
      assert.equal(write.request.prompt, 'Reply OK.');
    }
    assert.equal(added.length, 2);
    assert.equal(closes, 1);
  }
});


test('model rows keep independent health results and only read inherited monitoring settings; bulk offers delete only', () => {
  const bulkCalls = [], messages = [];
  const rows = [
    { ...model, id: 'healthy', name: 'Healthy', live: { ...live, checkedAt: 100, outcome: 'ok', nextCheckAt: 0 }, recent: [] },
    { ...model, id: 'failing', name: 'Failing', live: { ...live, checkedAt: 200, outcome: 'timeout', nextCheckAt: 0 }, recent: [] },
  ];
  const render = harness('AiModels.tsx', 'AiModelList', {
    channel, models: rows, unavailable: false, filter: null, onFilter() {}, query: '', onQuery() {}, sort: 'created', onSort() {},
    selected: new Set(rows.map(row => row.id)), onSelect() {}, onBulk: (...args) => bulkCalls.push(args), bulkProgress: null,
    refreshInterval: 60000, results: {}, busy: null, focusId: null, onAdd() {}, onImport() {}, onHistory() {}, onCheck() {}, onEdit() {}, onDuplicate() {}, onDelete() {},
  }, {}, { messages, './AiParts': new Proxy({ availabilityInk: () => '' }, { get: (target, key) => target[key] ?? key }) });
  const list = render();
  const modelRows = all(list, node => typeof node.type === 'function' && node.type.name === 'ModelRow');
  assert.equal(modelRows.length, 2);
  const healthy = expand(modelRows.find(row => row.props.model.id === 'healthy')), failing = expand(modelRows.find(row => row.props.model.id === 'failing'));
  assert.ok(text(healthy).includes('ai.outcomes.ok'));
  assert.equal(text(healthy).includes('ai.outcomes.timeout'), false);
  assert.ok(text(failing).includes('ai.outcomes.timeout'));
  assert.equal(text(failing).includes('ai.outcomes.ok'), false);
  const pausedPublic = expand(modelRows[0].type({ ...modelRows[0].props, model: { ...model, enabled: false, isPublic: true, recent: [], live: { ...live, freshness: 'paused' } } }));
  assert.ok(text(pausedPublic).includes('ai.freshness.paused'));
  assert.equal(all(pausedPublic, node => node.type === 'EyeOff').length, 0, 'pausing does not label a public model private');
  for (const row of [healthy, failing, pausedPublic]) {
    assert.equal(all(row, node => node.type === 'Switch').length, 0);
    assert.deepEqual(all(row, node => node.type === 'DropdownItem').map(node => node.props.key), ['edit', 'duplicate', 'delete']);
    assert.equal(all(row, node => node.props.onValueChange && ['intervalSec', 'enabled', 'isPublic'].includes(node.props.name)).length, 0);
  }
  assert.ok(messages.some(message => message.key === 'everyMinutes' && message.values.n === 5), 'interval stays visible as read-only model output');
  const bulk = expand(list.props.toolbar);
  assert.deepEqual(all(bulk, node => node.type === 'Button').map(text), ['admin.action.delete', 'admin.ai.clearSelection']);
  button(bulk, 'admin.action.delete').props.onPress();
  assert.deepEqual(bulkCalls.map(([op, models]) => [op, models.map(model => model.id).sort()]), [['delete', ['failing', 'healthy']]]);
});
