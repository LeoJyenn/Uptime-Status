import { useApiErrorMessage } from '@/api/useApiErrorMessage';
import { toastError, toastInfo, toastLoading, toastSuccess } from '@/components/ui/ToastHost';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';

export type RefreshAction = (manual: boolean) => Promise<unknown> | unknown;

// Only countdown displays subscribe. Neither a new action closure nor a page
// render restarts the clock. Keep the remaining time when pausing manually.
function makeClock(interval: number) {
  let left = interval;
  const listeners = new Set<() => void>();
  return {
    interval,
    snapshot: () => left,
    subscribe(fn: () => void) {
      listeners.add(fn);
      return () => { listeners.delete(fn); };
    },
    set(ms: number) {
      if (left === ms) return;
      left = ms;
      listeners.forEach(fn => fn());
    },
  };
}

type Options = {
  busy?: boolean;
  initiallyPaused?: boolean;
  notifyAutoError?: boolean;
  paused?: boolean;
  onPausedChange?: (paused: boolean) => void;
};

export function useRefreshTimer(onRefresh: RefreshAction, interval = 60_000, lastRefresh: number | null = null, options: Options = {}) {
  const t = useTranslations('timer');
  const apiErrorMessage = useApiErrorMessage();
  const [localPaused, setPaused] = useState(Boolean(options.initiallyPaused));
  const paused = options.paused ?? localPaused;
  const [refreshing, setRefreshing] = useState(false);
  const lock = useRef(false);
  const clock = useMemo(() => makeClock(Math.max(0, interval)), [interval]);
  const { busy = false, notifyAutoError = false } = options;
  const refresh = useCallback(async (manual: boolean, action: RefreshAction = onRefresh) => {
    if (lock.current || busy) return;
    lock.current = true;
    setRefreshing(true);
    try {
      const id = manual ? await toastLoading(t('refreshing')) : undefined;
      try {
        await action(manual);
        if (manual) await toastSuccess(t('refreshSuccess'), id);
      } catch (error) {
        if (manual || notifyAutoError) await toastError(apiErrorMessage(error), id);
      }
    } finally {
      clock.set(clock.interval);
      lock.current = false;
      setRefreshing(false);
    }
  }, [clock, busy, notifyAutoError, onRefresh, t, apiErrorMessage]);
  const latest = useRef(refresh);
  useEffect(() => { latest.current = refresh; }, [refresh]);

  useEffect(() => {
    if (paused || busy || refreshing || !clock.interval) return;
    let timer: number | undefined;
    const available = () => !document.hidden && navigator.onLine !== false;
    const start = (resume: boolean) => {
      window.clearInterval(timer);
      if (!available()) return;
      if (resume) void latest.current(false);
      let previous = Date.now();
      timer = window.setInterval(() => {
        if (!available() || lock.current) return;
        const now = Date.now();
        const left = Math.max(0, clock.snapshot() - Math.max(0, now - previous));
        previous = now;
        clock.set(left);
        if (!left) void latest.current(false);
      }, 1000);
    };
    const resume = () => start(true);
    start(false);
    document.addEventListener('visibilitychange', resume);
    window.addEventListener('online', resume);
    window.addEventListener('offline', resume);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', resume);
      window.removeEventListener('online', resume);
      window.removeEventListener('offline', resume);
    };
  }, [clock, paused, busy, refreshing]);

  const togglePause = () => {
    void toastInfo(paused ? t('resumedInfo') : t('pausedInfo'));
    if (options.paused === undefined) setPaused(!paused);
    options.onPausedChange?.(!paused);
  };
  return {
    paused, refreshing: refreshing || busy, lastRefresh, clock, togglePause,
    refresh: () => void refresh(true),
    refreshWith: (action: RefreshAction) => void refresh(true, action),
  };
}

export type RefreshTimer = ReturnType<typeof useRefreshTimer>;
