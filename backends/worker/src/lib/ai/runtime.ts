import type { AiDayStat, AiHistoryPoint, AiModel, AiSkipReason } from '../../../../../shared/ai-management';
import { aiBackoff, aiDay, aiEntry, aiNextCheckAt, aiRetryScope, recordAiObservation, type AiRuntimeEntry, type AiRuntimeState } from '../../../../../shared/ai-runtime';
import type { Env } from '../../types';
import { loadPresentation } from '../presentation/store';
import { AnalyticsWriter, remainingAnalyticsPoints } from '../analytics-engine';
import { mapConcurrent } from '../concurrency';
import { getDB } from '../db/factory';
import { ExternalBudgetExceeded, type ExternalRequestBudget } from '../http/request-budget';
import { recoveryDuration } from '../jobs/alert-facts';
import { commitTickWrites, TickLeaseLost, type TickWriteBatch } from '../jobs/tick-commit';
import { prepareNotificationOutbox, retryPending } from '../notification/dispatch';
import type { NotifyEvent } from '../notification/message';
import { alertsSuppressed } from '../settings/maintenance';
import { readAll } from '../settings/store';
import { decryptAiCredential, decryptAiHeaders } from './credentials';
import { fetchAiModels, probeAiModel } from './probe';
import { DEFAULT_AI_REQUEST } from '../../../../../shared/ai-request';
import { validAiModelId } from '../../../../../shared/ai-probe';
import { AiStore, aiStorageError, type ChannelRow } from './store';
import { aiPerformance } from '../../../../../shared/ai-check';

export interface AiTickOptions { syncOnly?: boolean; versions?:Map<string,{revision:string;channelRevision:string}>; ids?:Set<string>; batch?:TickWriteBatch; onProcessed?:(id:string)=>void; beforeCheck?:(model:AiModel)=>boolean }
export async function runAiTick(env: Env, now: number, owner: string, ensureOwned: () => Promise<void>, budget: ExternalRequestBudget,options:AiTickOptions={}): Promise<void> {
  if (!(await loadPresentation(env)).config.aiEnabled) return;
  try { await run(env, now, owner, ensureOwned, budget,options); }
  catch (error) {
    if(options.batch)throw error;
    if (error instanceof TickLeaseLost) throw error;
    if (/NOT NULL constraint failed: ai_runtime.json|ai_configuration_changed|ai_runtime_changed/.test(String(error))) {
      console.info(JSON.stringify({ event: 'ai_tick_discarded', reason: 'configuration_or_state_changed' })); return;
    }
    console.warn(JSON.stringify({ event: 'ai_tick_incomplete', reason: aiStorageError(error).code }));
  }
}

export const AI_SYNC_INTERVAL_SEC = 30 * 60;

// The old runtime only stored an hourly deadline. Preserve elapsed time on upgrade.
function normalizeSyncInterval(state: AiRuntimeState) {
  if (state.syncIntervalSec === AI_SYNC_INTERVAL_SEC) return;
  const delta = AI_SYNC_INTERVAL_SEC - (state.syncIntervalSec ?? 3600);
  for (const entry of Object.values(state.channels)) {
    if (entry.nextSyncAt) entry.nextSyncAt += delta;
  }
  state.syncIntervalSec = AI_SYNC_INTERVAL_SEC;
}

export function syncSchedule(state: AiRuntimeState, channels: { id: string }[]) {
  normalizeSyncInterval(state);
  return {
    paused: state.syncPaused ?? false,
    intervalSec: AI_SYNC_INTERVAL_SEC,
    now: Math.floor(Date.now() / 1000),
    nextByChannel: Object.fromEntries(channels.map(({ id }) => [id, state.channels[id]?.nextSyncAt ?? 0])),
  };
}

/**
 * Mirror each channel's upstream model list into ai_models, at most once per
 * AI_SYNC_INTERVAL_SEC per channel (tracked as nextSyncAt in the runtime
 * state). Only a successful, non-empty list may add or delete models: a
 * failed fetch, an empty list, or an unsupported models endpoint changes
 * nothing, so an upstream outage can never wipe the monitored models.
 * Channels whose models are all disabled are left alone; a channel with no
 * models yet syncs so newly created channels populate themselves.
 *
 * 把每个渠道的上游模型名单镜像到 ai_models，每渠道至多每
 * AI_SYNC_INTERVAL_SEC 同步一次（nextSyncAt 记在 runtime 状态里）。
 * 只有拉取成功且名单非空时才增删模型；拉取失败、名单为空或不支持
 * models 端点时什么都不改，上游故障不会误删全部监控模型。
 * 模型全部停用的渠道不自动同步；尚无模型的渠道会同步以便自动填充。
 */
export interface AiChannelSyncResult { added: string[]; removed: string[]; removedIds: string[]; outcome: string; statusCode: number }

async function syncOneChannel(env: Env, now: number, ensureOwned: () => Promise<void>, budget: ExternalRequestBudget | undefined,
  store: AiStore, channel: ChannelRow, existing: AiModel[], state: AiRuntimeState, force: boolean): Promise<AiChannelSyncResult> {
  const none = (outcome: string, statusCode = 0): AiChannelSyncResult => ({ added: [], removed: [], removedIds: [], outcome, statusCode });
  if (!force && (channel.enabled === 0 || existing.length && !existing.some(model => model.enabled))) return none('skipped_disabled');
  const entry = state.channels[channel.id];
  if (!force && entry?.nextSyncAt && entry.nextSyncAt > now) return none('skipped_due');
  const markSynced = () => {
    state.channels[channel.id] = { revision: channel.check_revision, nextAllowedAt: entry?.revision === channel.check_revision ? entry.nextAllowedAt : 0, nextSyncAt: now + AI_SYNC_INTERVAL_SEC };
  };
  let apiKey: string, headers: Record<string, string>;
  try { apiKey = await decryptAiCredential(channel.credential_ciphertext, channel.id, env.ADMIN_TOKEN); headers = await decryptAiHeaders(channel.headers_ciphertext, channel.id, env.ADMIN_TOKEN); }
  catch { markSynced(); return none('credential_unavailable'); }
  if (budget && !budget.remaining) return none('skipped_budget');
  await ensureOwned();
  let result;
  try { result = await fetchAiModels({ protocol: channel.protocol, baseUrl: channel.base_url, headers, apiKey, timeoutMs: 15000 }, true, budget); }
  catch (error) { if (error instanceof ExternalBudgetExceeded) return none('skipped_budget'); throw error; }
  markSynced();
  if (result.outcome !== 'ok') return none(result.outcome, result.statusCode);
  if (!result.models.length) return none('empty_list', result.statusCode);
  if ((await store.channel(channel.id)).revision !== channel.revision) { delete state.channels[channel.id].nextSyncAt; return none('revision_conflict', result.statusCode); }
  await ensureOwned();
  const added: string[] = [], removed: string[] = [], removedIds: string[] = [];
  const remoteIds = new Set(result.models.map(model => model.id));
  for (const model of existing) {
    if (remoteIds.has(model.modelId)) continue;
    try {
      await store.remove('models', model.id, model.revision);
      await getDB(env).execute(store.sql('DELETE FROM ai_daily WHERE model_id=?'), [model.id]);
      delete state.models[model.id]; removed.push(model.modelId); removedIds.push(model.id);
    } catch (error) { if (aiStorageError(error).code !== 'revision_conflict') throw error; }
  }
  const takenIds = new Set(existing.map(model => model.modelId)), takenNames = new Set(existing.filter(model => remoteIds.has(model.modelId)).map(model => model.name));
  for (const remote of result.models) {
    if (takenIds.has(remote.id) || !validAiModelId(channel.protocol, remote.id)) continue;
    const name = remote.name && !takenNames.has(remote.name) ? remote.name : remote.id;
    if (takenNames.has(name)) continue;
    try {
      await store.saveModel({ channelId: channel.id, name, modelId: remote.id, timeoutMs: 30000, request: DEFAULT_AI_REQUEST });
      takenNames.add(name); added.push(remote.id);
    } catch (error) { if (aiStorageError(error, true).code !== 'duplicate_model') throw error; }
  }
  return { added, removed, removedIds, outcome: 'ok', statusCode: result.statusCode };
}

async function syncAiModels(env: Env, now: number, ensureOwned: () => Promise<void>, budget: ExternalRequestBudget,
  store: AiStore, channels: ChannelRow[], allModels: AiModel[], state: AiRuntimeState): Promise<boolean> {
  let changed = false;
  for (const channel of channels) {
    const result = await syncOneChannel(env, now, ensureOwned, budget, store, channel, allModels.filter(model => model.channelId === channel.id), state, false);
    if (result.added.length || result.removed.length) changed = true;
  }
  return changed;
}

/**
 * Manual sync for one channel: same add/delete logic as the half-hourly auto-sync,
 * but ignores nextSyncAt (and the all-disabled skip, since the admin asked
 * explicitly), then pushes nextSyncAt 30 minutes out. The runtime-state write is
 * revision-guarded and merged onto a fresh read so a concurrent tick's state
 * is not clobbered; only this channel's entry and removed models are touched.
 *
 * 手动同步单个渠道：与每半小时自动同步相同的增删逻辑，但不受 nextSyncAt
 * 限制（管理员显式操作，也不跳过全停用渠道），完成后把 nextSyncAt 推后
 * 半小时。runtime 状态以 revision 守卫合并写回，只动本渠道条目与已删模型，
 * 不覆盖并发 tick 的状态。
 */
export async function syncAiChannelNow(env: Env, channelId: string): Promise<AiChannelSyncResult & { syncedAt: number }> {
  const db = getDB(env), store = new AiStore(db), now = Math.floor(Date.now() / 1000);
  const channel = await store.channel(channelId);
  const stored = await store.runtime(), state: AiRuntimeState = structuredClone(stored.state);
  const existing = (await store.models()).filter(model => model.channelId === channel.id);
  const result = await syncOneChannel(env, now, async () => {}, undefined, store, channel, existing, state, true);
  if (stored.available && result.outcome !== 'revision_conflict') {
    for (let attempt = 0; attempt < 3; attempt++) {
      const fresh = await store.runtime();
      if (!fresh.available) break;
      const merged: AiRuntimeState = structuredClone(fresh.state);
      normalizeSyncInterval(merged);
      if (state.channels[channel.id]) merged.channels[channel.id] = { ...merged.channels[channel.id], ...state.channels[channel.id],
        nextAllowedAt: merged.channels[channel.id]?.revision === channel.check_revision ? merged.channels[channel.id].nextAllowedAt : state.channels[channel.id].nextAllowedAt };
      for (const id of result.removedIds) delete merged.models[id];
      const write = await db.execute(store.sql('UPDATE ai_runtime SET json=?,revision=? WHERE id=1 AND revision=?'),
        [JSON.stringify(merged), crypto.randomUUID(), fresh.revision]);
      if (write.rowsAffected === 1) break;
    }
  }
  return { ...result, syncedAt: now };
}

async function run(env: Env, now: number, owner: string, ensureOwned: () => Promise<void>, budget: ExternalRequestBudget,options:AiTickOptions): Promise<void> {
  const db = getDB(env), store = new AiStore(db), stored = await store.runtime();
  if (!stored.available) return;
  const channels = await db.query<ChannelRow>('SELECT * FROM ai_channels');
  const state: AiRuntimeState = structuredClone(stored.state);
  if (channels.length) normalizeSyncInterval(state);
  let allModels = await store.models();
  // Auto-sync only on full ticks; scoped queue ticks check due models only.
  // 仅全量 tick 做自动同步；队列的限定 tick 只检查到期模型。
  if (!state.syncPaused && !options.ids && !options.versions && !options.batch && channels.length &&
      await syncAiModels(env, now, ensureOwned, budget, store, channels, allModels, state)) allModels = await store.models();
  // Queue producers own discovery; consumers alone run paid model probes.
  const models = options.syncOnly ? [] : allModels.filter(model=>(!options.ids||options.ids.has(model.id))&&(!options.versions||options.versions.get(model.id)?.revision===model.live.revision&&options.versions.get(model.id)?.channelRevision===model.live.channelRevision));
  if (!models.length && !Object.keys(stored.state.models).length && !Object.keys(stored.state.channels).length && JSON.stringify(state) === JSON.stringify(stored.state)) return;
  const events: NotifyEvent[] = [], points: { model: AiModel; point: AiHistoryPoint }[] = [];
  const closed = new Map<string, AiDayStat[]>(), guarded = new Map<string, { model: AiModel; channel: ChannelRow }>();
  const { values } = await readAll(env), required = values['monitor.defaultRetries'] as number;
  const suppressed = (await alertsSuppressed(env, new Date(now*1000))).suppressed;
  let slots = remainingAnalyticsPoints(env);
  const flush = (model: AiModel, channel: ChannelRow, entry: AiRuntimeEntry) => {
    if (suppressed || !entry.alertPending || !entry.checkedAt || now > entry.checkedAt + model.intervalSec*2) return;
    events.push({ aiModelId: model.id, aiRevision: model.live.revision, aiChannelRevision: channel.check_revision,
      aiChannelName: channel.name,
      ...(entry.settled === 'up' && entry.announced === 'down' && entry.outcome === 'ok' && entry.pendingRecoverySec !== undefined
        ? { durationSec: entry.pendingRecoverySec } : {}),
      notificationChannelIds: JSON.parse(channel.notification_channel_ids), notificationEnabled: channel.notification_enabled !== 0, aiChannelId: channel.id, monitorId: `ai:${model.id}`, monitorName: model.name, monitorTarget: model.name, monitorType: 'ai',
      status: entry.settled === 'up' ? 1 : 0, prevStatus: entry.announced === 'up' ? 1 : 0, message: entry.outcome,
      statusCode: entry.statusCode, latencyMs: entry.latencyMs, at: now, eventKey: `ai:${entry.runId}:${entry.settled}` });
    entry.announced = entry.settled; entry.alertPending = false;
    delete entry.pendingRecoverySec;
  };
  const skip = (entry: AiRuntimeEntry, model: AiModel, reason: AiSkipReason, next = now + 60) => {
    entry.lastAttemptAt = now; entry.skipReason = reason; entry.nextCheckAt = Math.max(next, now+60);
    if(reason!=='budget_exhausted')options.onProcessed?.(model.id);
  };
  for (const id of Object.keys(state.models)) if (!allModels.some(model => model.id === id)) delete state.models[id];
  for (const id of Object.keys(state.channels)) if (!channels.some(channel => channel.id === id)) delete state.channels[id];
  const executions = await mapConcurrent(channels, 6, async channel => {
    const candidates = models.filter(model => model.channelId === channel.id && model.enabled && model.live.channelRevision === channel.check_revision).sort((a,b) => (state.models[a.id]?.nextCheckAt ?? 0) - (state.models[b.id]?.nextCheckAt ?? 0) || a.id.localeCompare(b.id));
    for (const model of candidates) {
      const entry = aiEntry({ revision: model.live.revision }, channel.check_revision, state.models[model.id]);
      state.models[model.id] = entry; guarded.set(model.id, { model, channel });
      flush(model, channel, entry);
      if (entry.nextCheckAt > now) {options.onProcessed?.(model.id);continue;}
      const cooldown = state.channels[channel.id];
      if (cooldown?.revision === channel.check_revision && cooldown.nextAllowedAt > now) { skip(entry, model, 'channel_backoff', cooldown.nextAllowedAt); continue; }
      if (!env.UPTIME) { skip(entry, model, 'source_unavailable', now+model.intervalSec); continue; }
      if (!budget.remaining || slots <= 0) { skip(entry, model, 'budget_exhausted'); continue; }
      if(options.beforeCheck&&!options.beforeCheck(model)){skip(entry,model,'budget_exhausted');continue;}
      let apiKey: string, headers: Record<string, string>;
      try { apiKey = await decryptAiCredential(channel.credential_ciphertext, channel.id, env.ADMIN_TOKEN); headers = await decryptAiHeaders(channel.headers_ciphertext, channel.id, env.ADMIN_TOKEN); }
      catch { skip(entry, model, 'credential_unavailable', now+model.intervalSec); continue; }
      await ensureOwned();
      if (!(await loadPresentation(env)).config.aiEnabled) return;
      // Recheck authoritative settings immediately before dispatch, not only when the tick/queue loaded.
      const current = await db.queryOne<{ revision: string; channel_revision: string; enabled: number }>(store.sql('SELECT m.revision,c.revision AS channel_revision,COALESCE(c.enabled,m.enabled) AS enabled FROM ai_models m JOIN ai_channels c ON c.id=m.channel_id WHERE m.id=?'), [model.id]);
      if (!current || current.enabled !== 1 || current.revision !== model.revision || current.channel_revision !== channel.revision) throw new Error('ai_configuration_changed');
      slots--;
      let result;
      try { result = await probeAiModel({ protocol: channel.protocol, baseUrl: channel.base_url, headers, apiKey, model: model.modelId, request: model.request, timeoutMs: model.timeoutMs }, budget); }
      catch (error) { if (error instanceof ExternalBudgetExceeded) { skip(entry, model, 'budget_exhausted'); continue; } throw error; }
      if (result.outcome === 'invalid_config') { skip(entry, model, 'configuration_invalid', now+model.intervalSec); continue; }
      const point: AiHistoryPoint = { ...aiPerformance(result), checkedAt: Math.floor(Date.now()/1000), outcome: result.outcome, latencyMs: result.latencyMs, statusCode: result.statusCode,
        revision: model.live.revision, channelRevision: channel.check_revision, runId: crypto.randomUUID() };
      if (entry.checkedAt > point.checkedAt) continue;
      // The OK observation clears failureSince. Freeze the interval before that reset,
      // so maintenance delays and subsequent OK checks never extend the outage.
      if (entry.settled === 'down' && entry.announced === 'down' && point.outcome === 'ok') {
        const start = entry.failureSince;
        entry.pendingRecoverySec = !entry.failureSinceEstimated && start != null && start <= entry.checkedAt
          ? recoveryDuration(start, point.checkedAt).durationSec : undefined;
      }
      const day = recordAiObservation(entry, point, model.intervalSec, required);
      if (!entry.alertPending || entry.settled !== 'up') delete entry.pendingRecoverySec;
      if (day) closed.set(model.id, [...closed.get(model.id) ?? [], day]);
      const backoff = aiBackoff(result.outcome, model.intervalSec, result.retryAfterSec);
      if (backoff) {
        entry.nextCheckAt = aiNextCheckAt(point.checkedAt, backoff);
        if (aiRetryScope(result.outcome) === 'channel') {
          state.channels[channel.id] = { revision: channel.check_revision, nextAllowedAt: entry.nextCheckAt, nextSyncAt: state.channels[channel.id]?.nextSyncAt };
        }
      }
      flush(model, channel, entry);
      points.push({ model, point });
      options.onProcessed?.(model.id);
    }
  });
  const rejected = executions.find((result): result is PromiseRejectedResult => result.status === 'rejected');
  if (rejected) throw rejected.reason;
  if (JSON.stringify(state) === JSON.stringify(stored.state)) return;
  await ensureOwned();
  const writes = [...await aiDayWrites(env, closed), ...await prepareNotificationOutbox(env, events, now)];
  const snapshots = [...guarded.values()];
  if (db.type === 'd1') {
    const versions = snapshots.map(({model,channel}) => ({id:model.id,revision:model.revision,channelRevision:channel.revision}));
    writes.push({ sql: `UPDATE ai_runtime SET json=CASE WHEN revision=? AND NOT EXISTS (
      SELECT 1 FROM json_each(?) s LEFT JOIN ai_models m ON m.id=json_extract(s.value,'$.id') LEFT JOIN ai_channels c ON c.id=m.channel_id
      WHERE m.id IS NULL OR m.revision<>json_extract(s.value,'$.revision') OR c.id IS NULL OR c.revision<>json_extract(s.value,'$.channelRevision') OR COALESCE(c.enabled,m.enabled)<>1
      ) THEN ? ELSE NULL END,revision=? WHERE id=1`, params: [stored.revision, JSON.stringify(versions), JSON.stringify(state), crypto.randomUUID()] });
    if(options.batch)options.batch.writes.push(...writes);
    else await commitTickWrites(db, owner, Math.floor(Date.now()/1000), writes);
  } else {
    const validate=async(tx:import('../db/adapter').DBAdapter)=>{
      const lease = await tx.queryOne<{ owner: string; lease_until: number }>('SELECT owner,lease_until FROM cron_tick_lease WHERE id=1 FOR UPDATE');
      if (lease?.owner !== owner || Number(lease.lease_until) <= Math.floor(Date.now()/1000)) throw new TickLeaseLost();
      for (const { model, channel } of snapshots) {
        const current = await tx.queryOne('SELECT m.id FROM ai_models m JOIN ai_channels c ON c.id=m.channel_id WHERE m.id=$1 AND m.revision=$2 AND c.revision=$3 AND COALESCE(c.enabled,m.enabled)=1 FOR SHARE OF m,c', [model.id, model.revision, channel.revision]);
        if (!current) throw new Error('ai_configuration_changed');
      }
      const runtime = await tx.queryOne<{ revision: string }>('SELECT revision FROM ai_runtime WHERE id=1 FOR UPDATE');
      if (runtime?.revision !== stored.revision) throw new Error('ai_runtime_changed');
    };
    writes.push({sql:'UPDATE ai_runtime SET json=$1,revision=$2 WHERE id=1',params:[JSON.stringify(state),crypto.randomUUID()]});
    if(options.batch){options.batch.checks.push(validate);options.batch.writes.push(...writes);}
    else await db.transaction(async tx=>{await validate(tx);for(const write of writes)await tx.execute(write.sql,write.params);});
  }
  const publish=()=>{
  const writer = new AnalyticsWriter(env);
  for (const { model, point } of points) {
    try { writer.write({ indexes: [`ai:${model.id}`], blobs: [point.outcome, point.runId, 'ai_model', point.revision, point.channelRevision, JSON.stringify(aiPerformance(point))], doubles: [point.latencyMs, point.outcome === 'ok' ? 1 : 0, point.statusCode, point.checkedAt] }); }
    catch { console.warn(JSON.stringify({ event: 'ai_history_write_failed' })); }
  }
  };
  if(options.batch){options.batch.afterCommit.push(publish);return;}
  publish();
  if (events.length) await retryPending(env, now, budget, 10);
}

export async function aiDayWrites(env: Env, completed: Map<string, AiDayStat[]>): Promise<{ sql: string; params: unknown[] }[]> {
  if (!completed.size) return [];
  const db = getDB(env), rows = await db.query<{ model_id: string; days_json: string }>('SELECT model_id,days_json FROM ai_daily');
  const { values } = await readAll(env), floor = new Date(Date.now() - Number(values['retention.availabilityDays'])*86400000).toISOString().slice(0,10);
  const writes: { sql: string; params: unknown[] }[] = [];
  for (const [id, days] of completed) {
    const previous = rows.find(row => row.model_id === id), map = new Map<string,AiDayStat>((JSON.parse(previous?.days_json ?? '[]') as AiDayStat[]).map(day => [day.date,day]));
    for (const day of days) map.set(day.date, day);
    const json = JSON.stringify([...map.values()].filter(day => day.date >= floor).sort((a,b) => a.date.localeCompare(b.date)));
    if (json !== previous?.days_json) writes.push({ sql: new AiStore(db).sql('INSERT INTO ai_daily(model_id,days_json) VALUES(?,?) ON CONFLICT(model_id) DO UPDATE SET days_json=excluded.days_json'), params: [id,json] });
  }
  return writes;
}

export async function archiveAiDays(env: Env, now: number): Promise<void> {
  const store = new AiStore(getDB(env)), stored = await store.runtime();
  if (!stored.available) return;
  const today = new Date(now*1000).toISOString().slice(0,10), ids = new Set((await store.models()).map(model => model.id)), days = new Map<string,AiDayStat[]>();
  for (const [id,entry] of Object.entries(stored.state.models)) if (ids.has(id) && entry.day && entry.day.date < today) days.set(id,[aiDay(entry.day)]);
  const writes = await aiDayWrites(env, days);
  if (writes.length) await getDB(env).commit(writes);
}
