
import { requestJson } from '@/api/client';
import { useCallback, useMemo } from 'react';
import { useSnapshotExpired } from './useSnapshotExpired';
import { ApiError, isRetryableApiError } from '@/api/errors';
import { publicApiUrl } from '@/api/public-url';
import { usePageConfig, usePageConfigKey } from '@/components/context/PageConfigContext';
import { fetchPublicConfig, publicConfigKey } from '@/config/api';
import { usePublicConfigResource } from '@/config/usePublicConfig';
import type { MonitorResponse, MonitoringData } from '@/types/monitor';
import type { SWRConfiguration } from 'swr';
import useSWR, { mutate, useSWRConfig } from 'swr';
import type { PublicAiModel } from '../../../../shared/ai-management';
import type { PublicIncident } from '@/lib/status-operations';

/**
 * swr 通用 fetcher / Shared SWR fetcher
 * @param url - 请求的 URL / Request URL
 * @returns 解析后的 JSON data / Parsed JSON data
 * @throws 请求失败抛出错误 / Throws if the request fails
 */
const fetcher = async <T>(url: string): Promise<T> => {
  if (url.split('?')[0].endsWith('/api/public/config')) return fetchPublicConfig(url) as Promise<T>;
  const data = await requestJson<Record<string, unknown>>(url);
  return { ...data, receivedAt: Date.now() } as T;
};

/**
 * SWR Cache Key / SWR 缓存键
 */
export const SWR_KEYS = {
  MONITOR: (pageId: string) => publicApiUrl('/api/public/monitors', pageId),
  AI: (pageId: string) => publicApiUrl('/api/public/ai/models', pageId),
  INCIDENTS: (pageId: string) => publicApiUrl('/api/public/incidents', pageId),
  CONFIG: publicConfigKey,
};

export function usePublicIncidents(enabled = true) {
  const { pageId } = usePageConfig();
  const key = enabled ? SWR_KEYS.INCIDENTS(pageId) : null;
  const resource = useSWR<{ incidents: PublicIncident[] }>(key, fetcher, {
    revalidateOnFocus: false, revalidateOnReconnect: false, shouldRetryOnError: false,
  });
  const refresh = useFeedRefresh(key, resource.mutate);
  return { ...resource, refresh };
}

// Bound revalidation records the failure with the cached response. SWR resolves
// mutate() even on errors, so also surface the error to the refresh control.
function useFeedRefresh(key: string | null, revalidate: () => Promise<unknown>) {
  const { cache } = useSWRConfig();
  return useCallback(async () => {
    if (!key) return;
    await revalidate();
    const error = cache.get(key)?.error;
    if (error) throw error;
  }, [key, revalidate, cache]);
}

export function usePublicAiModels(enabled = true) {
  const { pageId } = usePageConfig();
  const key = enabled ? SWR_KEYS.AI(pageId) : null;
  const resource = useSWR<{ models: PublicAiModel[]; receivedAt: number }>(key, fetcher, {
    revalidateOnFocus: false, revalidateOnReconnect: false, shouldRetryOnError: false,
  });
  const refresh = useFeedRefresh(key, resource.mutate);
  const expired = useSnapshotExpired(resource.data?.receivedAt);
  const data = useMemo(() => !expired || !resource.data ? resource.data : ({
    ...resource.data, models: resource.data.models.map(model => ({
      ...model, live: { ...model.live, freshness: 'stale' as const, skipReason: null },
    })),
  }), [resource.data, expired]);
  return { ...resource, data, expired, refresh };
}

/**
 * 默认配置 / Default configuration
 */
const DEFAULT_SWR_CONFIG: SWRConfiguration = {
  revalidateOnFocus: false,
  revalidateOnReconnect: true,
  dedupingInterval: 3000,
  errorRetryCount: 3,
  errorRetryInterval: 1000,
  shouldRetryOnError: isRetryableApiError,
  loadingTimeout: 5000,
};

interface PrefetchOptions {
  ttlMs?: number;
  force?: boolean;
}

const EMPTY_GROUPS: MonitorResponse['monitorGroups'] = [];
const EMPTY_DATA: MonitoringData = { heartbeatList: {}, uptimeList: {} };
const DEFAULT_PREFETCH_TTL_MS = 30_000;
const MAX_CONCURRENT_PREFETCHES = 2;

let activePrefetches = 0;
const prefetchedAt = new Map<string, number>();
const inFlightPrefetchKeys = new Set<string>();

/** 将预取结果写入 SWR 缓存；跳过或失败时返回 false。 / Populate the SWR cache; return false when skipped or failed. */
export async function prefetchSWRKey<T>(key: string, options: PrefetchOptions = {}) {
  const ttlMs = options.ttlMs ?? DEFAULT_PREFETCH_TTL_MS;
  const now = Date.now();
  const lastPrefetchedAt = prefetchedAt.get(key);

  // TTL 和并发上限共同限制反复悬停带来的预取请求。 / TTL and concurrency limits bound prefetches from repeated hovering.
  if (!options.force && lastPrefetchedAt && now - lastPrefetchedAt < ttlMs) {
    return false;
  }

  if (inFlightPrefetchKeys.has(key) || activePrefetches >= MAX_CONCURRENT_PREFETCHES) {
    return false;
  }

  activePrefetches += 1;
  prefetchedAt.set(key, now);
  inFlightPrefetchKeys.add(key);

  try {
    await mutate(key, fetcher<T>(key), {
      populateCache: true,
      revalidate: false,
    });

    return true;
  } catch {
    return false;
  } finally {
    activePrefetches -= 1;
    inFlightPrefetchKeys.delete(key);
  }
}

/**
 * 获取监控数据的 hook / Hook for fetching monitor data
 * @param config - SWR 配置 / SWR configuration
 * @returns 监控数据、加载状态和错误信息 / Monitor data, loading state, and error
 */
export function useMonitorData(config?: SWRConfiguration, enabled = true) {
  const { pageId } = usePageConfig();
  const key = enabled ? SWR_KEYS.MONITOR(pageId) : null;
  const {
    data,
    error,
    isLoading,
    mutate: revalidate,
  } = useSWR<MonitorResponse & { receivedAt: number }>(key, fetcher, {
    ...DEFAULT_SWR_CONFIG,
    refreshInterval: 0,
    revalidateOnReconnect: false,
    shouldRetryOnError: false,
    keepPreviousData: false,
    ...config,
  });

  const refresh = useFeedRefresh(key, revalidate);
  const hidden = error instanceof ApiError && [401, 403, 404].includes(error.status);
  const snapshot = hidden || !enabled ? undefined : data;
  const expired = useSnapshotExpired(snapshot?.receivedAt);
  const stale = expired || Boolean(error);
  const monitorGroups = useMemo(() => {
    const groups = snapshot?.monitorGroups ?? EMPTY_GROUPS;
    return !stale ? groups : groups.map(group => ({ ...group,
      monitorList: group.monitorList.map(monitor => ({ ...monitor, snapshotStale: true })),
    }));
  }, [snapshot, stale]);
  return {
    monitorGroups, expired, refresh,
    receivedAt: snapshot?.receivedAt ?? null,
    monitoringData: snapshot?.data ?? EMPTY_DATA,
    isLoading,
    isError: !!error,
    error,
    revalidate,
  };
}

/**
 * 获取单个 monitor 数据 / Fetch a single monitor
 * @param monitorId - 监控 ID / Monitor ID
 * @param config - SWR 配置选项 / SWR configuration options
 * @returns 特定监控的数据、加载状态和错误信息 / The monitor data, loading state, and error
 */
export function useMonitor(monitorId: number | string, config?: SWRConfiguration) {
  const numericId = typeof monitorId === 'string' ? Number.parseInt(monitorId, 10) : monitorId;
  const { monitorGroups, monitoringData: feed, isLoading, error, revalidate, refresh, expired } = useMonitorData(config);
  const monitor = monitorGroups
    .flatMap(group => group.monitorList)
    .find(m => m.id === numericId);

  const monitoringData: MonitoringData = {
    heartbeatList: {
      [numericId]: feed.heartbeatList[numericId] || [],
    },
    uptimeList: {
      [`${numericId}_24`]: feed.uptimeList[`${numericId}_24`] ?? null,
    },
    uptimeCoverage: {
      [`${numericId}_24`]: feed.uptimeCoverage?.[`${numericId}_24`] ?? 0,
    },
  };

  return {
    monitor, refresh, expired,
    monitoringData,
    isLoading,
    isError: !!error,
    error,
    revalidate,
  };
}

/**
 * 获取 SWR 全局配置 / Fetch global SWR configuration
 * @param config - SWR 配置选项 / SWR configuration options
 * @returns 全局配置数据、加载状态和错误信息 / Global configuration data, loading state, and error
 */
export function useConfig(config?: SWRConfiguration) {
  const key = usePageConfigKey();
  const { data, error, isLoading, refresh: revalidate } = usePublicConfigResource(key, config);
  return { config: data, isLoading, isError: !!error, error, revalidate };
}
