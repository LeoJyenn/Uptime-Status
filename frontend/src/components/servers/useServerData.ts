import { requestJson } from '@/api/client';
import { publicApiUrl } from '@/api/public-url';
import { ApiError } from '@/api/errors';
import { useCallback, useEffect, useRef, useState } from 'react';

interface Resource<T> { path: string | null; data: T | null; error: unknown; refreshing: boolean; updatedAt: number | null }

/**
 * Last successful response per path, kept across page switches so returning
 * to the machines page renders instantly with the previous data while a
 * background refresh runs, instead of blanking to the skeleton every time.
 * 跨切页保留每个路径上次成功响应：切回机器页立即显示旧数据并后台刷新，
 * 不再每次空白骨架屏。
 */
const cache = new Map<string, { data: unknown; updatedAt: number }>();
const prefetching = new Map<string, Promise<void>>();

/** Warm the cache (and only the cache) for a path, e.g. before navigating. */
export function prefetchServerData(path: string, maxAgeMs = 15_000, target?: URL): Promise<void> {
  // The source page may be /ai or /. Resolve against the target view and
  // never share results with a theme preview.
  path = publicApiUrl(path, undefined, target ?? { origin: window.location.origin, pathname: '/servers', search: '' });
  const hit = cache.get(path);
  if (hit && Date.now() - hit.updatedAt < maxAgeMs) return Promise.resolve();
  const pending = prefetching.get(path);
  if (pending) return pending;
  const task = requestJson(path)
    .then(data => { cache.set(path, { data, updatedAt: Date.now() }); })
    .catch(error => {
      if (error instanceof ApiError && [401, 403, 404].includes(error.status)) cache.delete(path);
    })
    .finally(() => { prefetching.delete(path); });
  prefetching.set(path, task);
  return task;
}

function cachedState<T>(path: string | null): Resource<T> {
  const hit = path ? cache.get(path) : undefined;
  return { path, data: (hit?.data as T) ?? null, error: null, refreshing: false, updatedAt: hit?.updatedAt ?? null };
}

/**
 * 自动轮询仅在标签页可见时运行；interval=0 暂停轮询，初次和手动请求仍可执行。
 * Poll automatically only while visible; interval=0 pauses polling, not initial or manual requests.
 * 刷新失败保留旧数据；401/403/404 清除旧数据，避免继续展示不可访问的对象。
 * Retain data after refresh failures; clear it on 401/403/404 to stop showing inaccessible objects.
 */
export function useServerData<T>(path: string | null, interval = 0) {
  path = path ? publicApiUrl(path) : null;
  const [state, setState] = useState<Resource<T>>(() => cachedState<T>(path));
  const request = useRef<AbortController | null>(null);
  const refresh = useCallback(async (force = true, throwOnError = false) => {
    if (!path || request.current && !force) return;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setState(previous => {
      const base = previous.path === path && previous.data ? previous : cachedState<T>(path);
      return { ...base, path, refreshing: true };
    });
    try {
      const data = await requestJson<T>(path, { signal: controller.signal });
      if (controller.signal.aborted) return;
      cache.set(path, { data, updatedAt: Date.now() });
      if (!controller.signal.aborted && request.current === controller) setState({ path, data, error: null, refreshing: false, updatedAt: Date.now() });
    } catch (error) {
      if (controller.signal.aborted) return;
      const gone = error instanceof ApiError && [401, 403, 404].includes(error.status);
      if (gone) cache.delete(path);
      if (!controller.signal.aborted && request.current === controller) setState(previous => ({ ...previous, path, error, refreshing: false,
        data: gone ? null : previous.path === path ? previous.data : cachedState<T>(path).data }));
      if (throwOnError) throw error;
    } finally {
      if (request.current === controller) request.current = null;
    }
  }, [path]);
  useEffect(() => {
    if (!path) return;
    let live = true;
    const pending = prefetching.get(path);
    if (pending) {
      void pending.then(() => {
        if (!live || request.current) return;
        const hit = cache.get(path);
        if (hit && Date.now() - hit.updatedAt < 3000) setState(cachedState<T>(path));
        else void refresh();
      });
    } else {
      const hit = cache.get(path);
      if (!hit || Date.now() - hit.updatedAt >= 3_000) void refresh();
      else setState(cachedState<T>(path));
    }
    return () => { live = false; request.current?.abort(); request.current = null; };
  }, [path, refresh]);
  useEffect(() => {
    if (!interval || !path) return;
    const visible = () => { if (!document.hidden) void refresh(false); };
    const timer = window.setInterval(visible, interval);
    document.addEventListener('visibilitychange', visible);
    return () => { window.clearInterval(timer); document.removeEventListener('visibilitychange', visible); };
  }, [interval, path, refresh]);
  return { ...(state.path === path ? state : cachedState<T>(path)), refresh };
}
