import type { AiChannel, AiChannelInput, AiModel, AiModelValues } from '../../../../../shared/ai-management';
import { validAiModelId, type AiProtocol } from '../../../../../shared/ai-probe';
import type { DBAdapter } from '../db/adapter';
import { decryptAiCredential, decryptAiHeaders, encryptAiCredential } from './credentials';
import { AiError } from './validation';
import { aiEntry, aiLive, aiRetryScope, emptyAiRuntime, type AiRuntimeState } from '../../../../../shared/ai-runtime';
import { aiCheckError, aiPerformance } from '../../../../../shared/ai-check';
import { estimateAiMonthlyCost } from '../../../../../shared/ai-cost';
import { DEFAULT_AI_REQUEST, sameAiRequest, type AiRequestOptions } from '../../../../../shared/ai-request';

export interface ChannelRow {
  id: string; name: string; base_url: string; protocol: AiProtocol; credential_ciphertext: string;
  revision: string; check_revision: string; created_at: number; updated_at: number;
  headers_ciphertext: string; header_names_json: string;
  notification_channel_ids: string;
  notification_enabled: number;
  interval_sec: number | null; enabled: number | null; is_public: number | null;
  monitoringMigration?: AiChannel['monitoringMigration'];
}
interface ModelRow {
  id: string; channel_id: string; name: string; model_id: string; interval_sec: number; timeout_ms: number;
  enabled: number; is_public: number; revision: string; check_revision: string; created_at: number; updated_at: number;
  request_json: string;
  input_price_per_million: number | null; output_price_per_million: number | null;
}

interface EffectiveModelRow extends ModelRow {
  channel_name: string; channel_revision: string;
  effective_interval: number; effective_enabled: number; effective_public: number;
}
const MODEL_SELECT = `SELECT m.*,c.check_revision AS channel_revision,c.name AS channel_name,
  COALESCE(c.interval_sec,m.interval_sec) AS effective_interval,
  COALESCE(c.enabled,m.enabled) AS effective_enabled,COALESCE(c.is_public,m.is_public) AS effective_public
  FROM ai_models m JOIN ai_channels c ON c.id=m.channel_id`;

export function channelView(row: ChannelRow): AiChannel {
  return { id: row.id, name: row.name, baseUrl: row.base_url, protocol: row.protocol, hasApiKey: Boolean(row.credential_ciphertext), headerNames: JSON.parse(row.header_names_json),
    intervalSec: row.interval_sec ?? Math.max(...(row.monitoringMigration?.intervals.length ? row.monitoringMigration.intervals : [300])), enabled: row.interval_sec === null ? false : row.enabled === 1, isPublic: row.interval_sec === null ? false : row.is_public === 1,
    ...(row.monitoringMigration ? { monitoringMigration: row.monitoringMigration } : {}),
    notificationChannelIds: JSON.parse(row.notification_channel_ids), notificationEnabled: row.notification_enabled !== 0, revision: row.revision, createdAt: Number(row.created_at), updatedAt: Number(row.updated_at) };
}
function modelView(raw: EffectiveModelRow, channelRevision: string, state: AiRuntimeState, available: boolean): AiModel {
  const row = { ...raw, interval_sec: Number(raw.effective_interval), enabled: Number(raw.effective_enabled), is_public: Number(raw.effective_public) };
  const probe = { revision: row.check_revision, enabled: Boolean(row.enabled), intervalSec: row.interval_sec };
  const request: AiRequestOptions = JSON.parse(row.request_json), recent = aiEntry(probe, channelRevision, state.models[row.id]).recent.map(point => ({ ...point, ...aiPerformance(point) }));
  const pricing = { inputPricePerMillion: row.input_price_per_million, outputPricePerMillion: row.output_price_per_million };
  return { id: row.id, channelId: row.channel_id, channelName: row.channel_name, name: row.name, modelId: row.model_id, intervalSec: row.interval_sec,
    timeoutMs: row.timeout_ms, enabled: Boolean(row.enabled), isPublic: Boolean(row.is_public), revision: row.revision,
    createdAt: Number(row.created_at), updatedAt: Number(row.updated_at), request, checkType: request.checkType ?? 'chat', stream: request.stream ?? false,
    ...pricing, costEstimate: estimateAiMonthlyCost({ ...pricing, ...probe, request }, recent),
    live: { ...aiLive(probe, channelRevision, state.models[row.id], Math.floor(Date.now()/1000), available), checkType: request.checkType ?? 'chat', stream: request.stream ?? false }, recent };
}

async function channelCheckChanged(previous: ChannelRow, input: AiChannelInput, material: string): Promise<boolean> {
  if (previous.base_url !== input.baseUrl || previous.protocol !== input.protocol) return true;
  try {
    if (input.apiKey !== undefined && input.apiKey !== await decryptAiCredential(previous.credential_ciphertext, previous.id, material)) return true;
    if (input.headers !== undefined) {
      const headers = await decryptAiHeaders(previous.headers_ciphertext, previous.id, material);
      if (Object.keys(headers).length !== Object.keys(input.headers).length || Object.entries(input.headers).some(([name, value]) => headers[name] !== value)) return true;
    }
    return false;
  } catch { return true; }
}

export function aiStorageError(error: unknown, model = false): AiError {
  if (error instanceof AiError) return error;
  const message = String(error), code = (error as { code?: string })?.code;
  if (code === '23505' || /UNIQUE constraint failed/i.test(message)) return new AiError(model ? 'duplicate_model' : 'duplicate_channel_name', 409);
  if (code === '23503' || /FOREIGN KEY constraint failed/i.test(message)) return new AiError('not_found', 404);
  if (code === '42P01' || code === '42703' || /no such table|no such column|has no column|relation .* does not exist/i.test(message)) return new AiError('ai_schema_required', 503);
  return new AiError('ai_storage_unavailable', 503);
}

export class AiStore {
  constructor(private db: DBAdapter) {}
  sql(query: string): string {
    let i = 0;
    return this.db.type === 'postgres' ? query.replace(/\?/g, () => `$${++i}`) : query;
  }

  private async migrationInfo(row: ChannelRow): Promise<ChannelRow> {
    if (row.interval_sec !== null) return row;
    const models = await this.db.query<Pick<ModelRow, 'interval_sec' | 'enabled' | 'is_public'>>(this.sql('SELECT interval_sec,enabled,is_public FROM ai_models WHERE channel_id=?'), [row.id]);
    row.monitoringMigration = { modelCount: models.length, intervals: [...new Set(models.map(model => Number(model.interval_sec)))].sort((a,b) => a-b),
      enabledCount: models.filter(model => model.enabled === 1).length, publicCount: models.filter(model => model.is_public === 1).length };
    return row;
  }
  async channels(): Promise<AiChannel[]> {
    // Ciphertext never enters management reads.
    const rows = await this.db.query<ChannelRow>(`SELECT id,name,base_url,protocol,CASE WHEN credential_ciphertext <> '' THEN 'set' ELSE '' END AS credential_ciphertext,header_names_json,notification_channel_ids,notification_enabled,interval_sec,enabled,is_public,revision,created_at,updated_at FROM ai_channels ORDER BY created_at,id`);
    return Promise.all(rows.map(async row => channelView(await this.migrationInfo(row))));
  }
  async channel(id: string): Promise<ChannelRow> {
    const row = await this.db.queryOne<ChannelRow>(this.sql('SELECT * FROM ai_channels WHERE id=?'), [id]);
    if (!row) throw new AiError('not_found', 404);
    return this.migrationInfo(row);
  }
  async models(): Promise<AiModel[]> {
    const rows = await this.db.query<EffectiveModelRow>(`${MODEL_SELECT} ORDER BY m.created_at,m.id`);
    const runtime = await this.runtime();
    return rows.map(row => modelView(row, row.channel_revision, runtime.state, runtime.available));
  }
  async model(id: string): Promise<AiModel> {
    const row = await this.db.queryOne<EffectiveModelRow>(this.sql(`${MODEL_SELECT} WHERE m.id=?`), [id]);
    if (!row) throw new AiError('not_found', 404);
    const runtime = await this.runtime();
    return modelView(row, row.channel_revision, runtime.state, runtime.available);
  }
  async runtime(): Promise<{ state: AiRuntimeState; revision: string; available: boolean }> {
    try {
      const row = await this.db.queryOne<{ json: string; revision: string }>('SELECT json,revision FROM ai_runtime WHERE id=1');
      if (!row) throw new AiError('ai_schema_required', 503);
      return { state: JSON.parse(row.json), revision: row.revision, available: true };
    } catch (error) {
      if (aiStorageError(error).code !== 'ai_schema_required') throw error;
      return { state: emptyAiRuntime(), revision: '', available: false };
    }
  }
  async saveChannel(input: AiChannelInput, material: string, id?: string, revision?: string, locked = false): Promise<AiChannel> {
    // Serialize channel timeout changes against model writes on PostgreSQL. D1 batches serialize writes.
    if (this.db.type === 'postgres' && !locked) return this.db.transaction(async tx => {
      if (id) await tx.queryOne('SELECT id FROM ai_channels WHERE id=$1 FOR UPDATE', [id]);
      return new AiStore(tx).saveChannel(input, material, id, revision, true);
    });
    const previous = id ? await this.channel(id) : undefined;
    if (previous && previous.revision !== revision) throw new AiError('revision_conflict', 409);
    const monitoringSupplied = input.intervalSec !== undefined || input.enabled !== undefined || input.isPublic !== undefined;
    if (previous?.interval_sec === null && (monitoringSupplied || input.confirmMonitoringMigration === true) &&
        !(input.confirmMonitoringMigration === true && input.intervalSec !== undefined && input.enabled !== undefined && input.isPublic !== undefined)) throw new AiError('invalid_request');
    const pending = previous?.interval_sec === null && !monitoringSupplied;
    const interval = pending ? null : input.intervalSec ?? previous?.interval_sec ?? 300;
    const enabled = pending ? null : Number(input.enabled ?? (previous ? previous.enabled === 1 : true));
    const isPublic = pending ? null : Number(input.isPublic ?? (previous ? previous.is_public === 1 : false));
    if (interval !== null && (!Number.isInteger(interval) || interval < 60 || interval > 86400)) throw new AiError('invalid_request');
    const modelRows = previous ? await this.db.query<ModelRow>(this.sql('SELECT * FROM ai_models WHERE channel_id=?'), [previous.id]) : [];
    if (interval !== null && modelRows.some(model => model.timeout_ms >= interval * 1000)) throw new AiError('invalid_request');
    if (previous) {
      if (modelRows.some(model => !validAiModelId(input.protocol, model.model_id))) throw new AiError('invalid_ai_model_id');
      for (const model of modelRows) { const error = aiCheckError(JSON.parse(model.request_json), input.protocol); if (error) throw new AiError(error); }
    }
    id ??= crypto.randomUUID();
    const ciphertext = input.apiKey === undefined ? previous!.credential_ciphertext : await encryptAiCredential(input.apiKey, id, material);
    const headersCiphertext = input.headers === undefined ? previous?.headers_ciphertext ?? '' : Object.keys(input.headers).length ? await encryptAiCredential(JSON.stringify(input.headers), `${id}:headers`, material) : '';
    const headerNames = input.headers === undefined ? JSON.parse(previous?.header_names_json ?? '[]') as string[] : Object.keys(input.headers).sort();
    const notificationChannelIds: string[] = input.notificationChannelIds ?? JSON.parse(previous?.notification_channel_ids ?? '[]');
    const notificationEnabled = input.notificationEnabled ?? previous?.notification_enabled !== 0;
    if (input.notificationChannelIds !== undefined) for (const channelId of notificationChannelIds) {
      if (!await this.db.queryOne(this.sql('SELECT id FROM notifications WHERE id=?'), [channelId])) throw new AiError('notification_channel_not_found');
    }
    const now = Math.floor(Date.now() / 1000), next = crypto.randomUUID();
    const checkRevision = previous && !await channelCheckChanged(previous, input, material) ? previous.check_revision : next;
    const params = [input.name, input.baseUrl, input.protocol, ciphertext, headersCiphertext, JSON.stringify(headerNames), JSON.stringify(notificationChannelIds), Number(notificationEnabled), interval, enabled, isPublic, next, checkRevision, now];
    const write = previous
      ? { sql: this.sql('UPDATE ai_channels SET name=?,base_url=?,protocol=?,credential_ciphertext=?,headers_ciphertext=?,header_names_json=?,notification_channel_ids=?,notification_enabled=?,interval_sec=?,enabled=?,is_public=?,revision=?,check_revision=?,updated_at=? WHERE id=? AND revision=? AND (CAST(? AS INTEGER) IS NULL OR NOT EXISTS (SELECT 1 FROM ai_models WHERE channel_id=? AND timeout_ms>=?))'), params: [...params, id, revision, interval, id, interval === null ? null : interval * 1000] }
      : { sql: this.sql('INSERT INTO ai_channels(name,base_url,protocol,credential_ciphertext,headers_ciphertext,header_names_json,notification_channel_ids,notification_enabled,interval_sec,enabled,is_public,revision,check_revision,updated_at,id,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)'), params: [...params, id, now] };
    const monitoringChanged = previous && (previous.interval_sec !== interval || previous.enabled !== enabled);
    if (monitoringChanged) {
      // Atomically merge scheduling changes with the channel write. Never overwrite an in-flight tick.
      let saved = false;
      for (let attempt = 0; attempt < 4; attempt++) {
        if (this.db.type === 'postgres') await this.db.queryOne('SELECT id FROM ai_runtime WHERE id=1 FOR UPDATE');
        const runtime = await this.runtime();
        if (!runtime.available) throw new AiError('ai_schema_required', 503);
        const state: AiRuntimeState = structuredClone(runtime.state);
        for (const model of modelRows) {
          const oldEnabled = previous.enabled ?? model.enabled, oldInterval = previous.interval_sec ?? model.interval_sec;
          if (!state.models[model.id] && !(oldEnabled === 0 && enabled === 1)) continue;
          const entry = state.models[model.id] ?? aiEntry({ revision: model.check_revision }, previous.check_revision);
          // Explicit skip/retry deadlines and shared channel 429 cooldown survive policy changes.
          const cooldown = state.channels[id]?.revision === previous.check_revision ? state.channels[id].nextAllowedAt : 0;
          const held = Math.max(cooldown || 0, entry.skipReason !== null || aiRetryScope(entry.outcome) !== null ? entry.nextCheckAt : 0);
          if (oldEnabled !== enabled || oldInterval !== interval) entry.nextCheckAt = Math.max(held,
            oldEnabled === 0 && enabled === 1 ? now + interval! : Math.max(now, (entry.lastAttemptAt || entry.checkedAt || now) + interval!));
          state.models[model.id] = entry;
        }
        const runtimeWrite = { sql: this.sql('UPDATE ai_runtime SET json=CASE WHEN revision=? AND EXISTS (SELECT 1 FROM ai_channels WHERE id=? AND revision=?) THEN ? ELSE NULL END,revision=? WHERE id=1'),
          params: [runtime.revision, id, next, JSON.stringify(state), crypto.randomUUID()] };
        try {
          const results = this.db.type === 'd1' ? await this.db.commit([write, runtimeWrite]) :
            [(await this.db.execute(write.sql, write.params)).rowsAffected, (await this.db.execute(runtimeWrite.sql, runtimeWrite.params)).rowsAffected];
          if (results.some(count => count !== 1)) throw new AiError('revision_conflict', 409);
          saved = true; break;
        } catch (error) {
          if (this.db.type !== 'd1' || !/NOT NULL constraint failed: ai_runtime.json/.test(String(error))) throw error;
          const current = await this.channel(id);
          if (current.revision !== revision) throw new AiError('revision_conflict', 409);
          if (interval !== null && await this.db.queryOne(this.sql('SELECT id FROM ai_models WHERE channel_id=? AND timeout_ms>=?'), [id, interval * 1000])) throw new AiError('invalid_request');
        }
      }
      if (!saved) throw new AiError('revision_conflict', 409);
    } else {
      const result = await this.db.execute(write.sql, write.params);
      if (result.rowsAffected !== 1) throw new AiError('revision_conflict', 409);
    }
    return channelView(await this.channel(id));
  }
  async saveModel(input: AiModelValues, id?: string, revision?: string, locked = false): Promise<AiModel> {
    if (this.db.type === 'postgres' && !locked) return this.db.transaction(async tx => {
      await tx.queryOne('SELECT id FROM ai_channels WHERE id=$1 FOR UPDATE', [input.channelId]);
      return new AiStore(tx).saveModel(input, id, revision, true);
    });
    const previous = id ? await this.model(id) : undefined;
    if (previous && previous.revision !== revision) throw new AiError('revision_conflict', 409);
    const channel = await this.channel(input.channelId);
    // Legacy columns are migration snapshots, never model-level controls. Existing pending models keep theirs.
    const samePending = channel.interval_sec === null && previous?.channelId === channel.id;
    const interval = channel.interval_sec ?? (samePending ? previous.intervalSec : channelView(channel).intervalSec);
    const enabled = channel.enabled ?? (samePending ? Number(previous.enabled) : 0);
    const isPublic = channel.is_public ?? (samePending ? Number(previous.isPublic) : 0);
    if (!Number.isInteger(input.timeoutMs) || input.timeoutMs < 1000 || input.timeoutMs > 60000 || input.timeoutMs >= interval * 1000) throw new AiError('invalid_request');
    if (!validAiModelId(channel.protocol, input.modelId)) throw new AiError('invalid_ai_model_id');
    const request = input.request ?? previous?.request ?? DEFAULT_AI_REQUEST;
    const error = aiCheckError({ ...request }, channel.protocol); if (error) throw new AiError(error);
    const inputPrice = input.inputPricePerMillion === undefined ? previous?.inputPricePerMillion ?? null : input.inputPricePerMillion;
    const outputPrice = input.outputPricePerMillion === undefined ? previous?.outputPricePerMillion ?? null : input.outputPricePerMillion;
    id ??= crypto.randomUUID();
    const now = Math.floor(Date.now() / 1000), next = crypto.randomUUID();
    const changed = !previous || previous.channelId !== input.channelId || previous.modelId !== input.modelId || previous.timeoutMs !== input.timeoutMs ||
      !sameAiRequest(previous.request, request);
    const checkRevision = previous && !changed ? previous.live.revision : next;
    const params = [input.channelId, input.name, input.modelId, interval, input.timeoutMs, enabled, isPublic, JSON.stringify(request), inputPrice, outputPrice, next, checkRevision, now];
    const result = previous
      ? await this.db.execute(this.sql('UPDATE ai_models SET channel_id=?,name=?,model_id=?,interval_sec=?,timeout_ms=?,enabled=?,is_public=?,request_json=?,input_price_per_million=?,output_price_per_million=?,revision=?,check_revision=?,updated_at=? WHERE id=? AND revision=? AND EXISTS (SELECT 1 FROM ai_channels WHERE id=? AND revision=?)'), [...params, id, revision, channel.id, channel.revision])
      : await this.db.execute(this.sql('INSERT INTO ai_models(channel_id,name,model_id,interval_sec,timeout_ms,enabled,is_public,request_json,input_price_per_million,output_price_per_million,revision,check_revision,updated_at,id,created_at) SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM ai_channels WHERE id=? AND revision=?)'), [...params, id, now, channel.id, channel.revision]);
    if (result.rowsAffected !== 1) throw new AiError('revision_conflict', 409);
    return this.model(id);
  }
  async remove(kind: 'channels' | 'models', id: string, revision: string): Promise<void> {
    if (kind === 'channels') await this.channel(id); else await this.model(id);
    const removed = await this.db.queryOne<{ id: string }>(this.sql(`DELETE FROM ai_${kind} WHERE id=? AND revision=? RETURNING id`), [id, revision]);
    if (!removed) throw new AiError('revision_conflict', 409);
  }
}
