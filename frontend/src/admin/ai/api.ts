import { requestJson } from '@/api/client';
import { isRetryableApiError } from '@/api/errors';
import useSWR from 'swr';
import type { AiChannel, AiChannelDetails, AiChannelInput, AiChannelUpdate, AiManualResult, AiModel, AiModelInput, AiModelUpdate, AiRemoteModels, AiSyncResult } from '../../../../shared/ai-management';

const root = '/api/admin/ai';
const path = (kind: 'channels' | 'models', id: string) => `${root}/${kind}/${encodeURIComponent(id)}`;
const write = <T>(url: string, method: string, body: unknown) => requestJson<T>(url, { method, body: JSON.stringify(body) });

export const AI_KEY = 'console:ai';

export interface SyncSchedule {
  paused: boolean;
  intervalSec: number;
  now: number;
  nextByChannel: Record<string, number>;
}

export const aiApi = {
  async list() {
    const [channels, models] = await Promise.all([
      requestJson<{ channels: AiChannel[]; sync?: SyncSchedule }>(`${root}/channels`),
      requestJson<{ models: AiModel[] }>(`${root}/models`),
    ]);
    const sync = channels.sync;
    if (!sync) return { ...channels, ...models, schedule: undefined };
    // Never treat an all-disabled channel as overdue. An empty one is eligible.
    const populated = new Set(models.models.map(m => m.channelId));
    const active = new Set(models.models.filter(m => m.enabled).map(m => m.channelId));
    const due = channels.channels.filter(c => !populated.has(c.id) || active.has(c.id))
      .map(c => sync.nextByChannel[c.id] ?? 0);
    const deadline = due.length ? Date.now() + Math.max(0, Math.min(...due) - sync.now) * 1000 : null;
    return { ...channels, ...models, schedule: { paused: sync.paused, intervalSec: sync.intervalSec, deadline } };
  },
  channel: (id: string) => requestJson<{ channel: AiChannelDetails }>(path('channels', id)),
  model: (id: string) => requestJson<{ model: AiModel }>(path('models', id)),
  createChannel: (input: AiChannelInput) => write<{ channel: AiChannel }>(`${root}/channels`, 'POST', input),
  updateChannel: (id: string, input: AiChannelUpdate) => write<{ channel: AiChannel }>(path('channels', id), 'PUT', input),
  createModel: (input: AiModelInput) => write<{ model: AiModel }>(`${root}/models`, 'POST', input),
  updateModel: (id: string, input: AiModelUpdate) => write<{ model: AiModel }>(path('models', id), 'PUT', input),
  remove: (kind: 'channels' | 'models', id: string, revision: string) => write<{ ok: true }>(path(kind, id), 'DELETE', { revision }),
  remoteModels: (channel: AiChannel) => requestJson<AiRemoteModels>(`${path('channels', channel.id)}/models`),
  pauseSync: (paused: boolean) => write<{ paused: boolean }>(`${root}/sync`, 'PUT', { paused }),
  syncChannel: (channel: AiChannel) => write<{ result: AiSyncResult }>(`${path('channels', channel.id)}/sync`, 'POST', { revision: channel.revision }),
  testChannel: (channel: AiChannel) => write<{ result: AiManualResult }>(`${path('channels', channel.id)}/test`, 'POST', { revision: channel.revision }),
  checkModel: (model: AiModel, channel: AiChannel) => write<{ result: AiManualResult }>(`${path('models', model.id)}/check`, 'POST', {
    revision: model.revision, channelRevision: channel.revision, confirmPaid: true,
  }),
};

// Bound concurrent writes to the shared runtime and keep going after an upstream failure.
export async function syncAllChannels(channels: AiChannel[]) {
  let cursor = 0, added = 0, removed = 0;
  const failed: string[] = [];
  async function worker() {
    while (cursor < channels.length) {
      const channel = channels[cursor++];
      try {
        const { result } = await aiApi.syncChannel(channel);
        added += result.added.length;
        removed += result.removed.length;
      } catch {
        failed.push(channel.name);
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(3, channels.length) }, worker));
  return { added, removed, failed };
}

export function useAiData(enabled: boolean) {
  return useSWR(enabled ? AI_KEY : null, aiApi.list, {
    refreshInterval: 0, // Shared with the header; managed by ConsoleClock.
    revalidateOnFocus: false,
    revalidateOnReconnect: false,
    keepPreviousData: true,
    dedupingInterval: 5_000,
    shouldRetryOnError: isRetryableApiError,
    errorRetryCount: 2,
  });
}

/** The channel's own model list, read only when asked for. / 渠道自身的模型列表，仅在需要时读取。 */
export function useRemoteModels(channel: AiChannel, requested: boolean) {
  return useSWR(requested ? ['console:ai:remote', channel.id, channel.revision] : null, () => aiApi.remoteModels(channel), {
    revalidateOnFocus: false,
    revalidateOnReconnect: false,
    revalidateIfStale: false,
    shouldRetryOnError: false,
  });
}
