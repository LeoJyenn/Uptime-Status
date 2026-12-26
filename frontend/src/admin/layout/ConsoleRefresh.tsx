import { RefreshControl } from '@/components/status-page/RefreshControl';
import { useRefreshTimer, type RefreshAction, type RefreshTimer } from '@/components/status-page/useRefreshTimer';
import { createContext, useContext, type ReactNode } from 'react';
import { useTranslations } from 'use-intl';
import { unstable_serialize, useSWRConfig } from 'swr';
import { AI_KEY } from '../ai/api';
import { PRESENTATION_KEY } from '../settings/presentation-api';
import { FLEET_KEY, OVERVIEW_KEY, useConsoleRefreshInterval } from '../useConsoleData';

type Scope = 'fleet' | 'ai' | 'status';
const Clock = createContext<{ timer: RefreshTimer; refresh: (scope: Scope) => Promise<void> } | null>(null);
const Paused = createContext(false);
export const useConsolePaused = () => useContext(Paused);

/** The top bar, sidebar and lists subscribe to the same SWR keys. Only one clock
 * may poll them, otherwise a paused list would still update via the top bar. */
export function ConsoleClock({ children }: { children: ReactNode }) {
  const { cache, mutate } = useSWRConfig();
  const interval = useConsoleRefreshInterval();
  const refresh = async (scope?: Scope) => {
    const keys = scope === 'fleet' ? [FLEET_KEY] : scope === 'ai' ? [AI_KEY] : [
      OVERVIEW_KEY, FLEET_KEY, ['console:events', 30], AI_KEY,
      ...(scope === 'status' ? [PRESENTATION_KEY] : []),
    ];
    // Revalidate mounted readers only. SWR may resolve with stale data after a
    // failed request; check its error before announcing manual success.
    const results = await Promise.allSettled(keys.map(async key => {
      const id = unstable_serialize(key);
      const state = cache.get(id);
      if (!scope && state?.isValidating) return;
      await mutate(key);
      const error = cache.get(id)?.error;
      if (error) throw error;
    }));
    const failure = results.find(result => result.status === 'rejected');
    if (failure) throw failure.reason;
  };
  const timer = useRefreshTimer(() => refresh(), interval);
  return (
    <Paused.Provider value={timer.paused}>
      <Clock.Provider value={{ timer, refresh }}>{children}</Clock.Provider>
    </Paused.Provider>
  );
}

export function ConsoleRefresh({ scope, busy, onManualRefresh }: { scope: Scope; busy?: boolean; onManualRefresh?: RefreshAction }) {
  const clock = useContext(Clock);
  if (!clock) return null;
  const { timer, refresh } = clock;
  const manualRefresh = () => timer.refreshWith(onManualRefresh ?? (() => refresh(scope)));
  return <RefreshControl busy={busy} timer={{ ...timer, refresh: manualRefresh }} />;
}

export function ConsoleIntervalLabel({ children }: { children: ReactNode }) {
  const paused = useConsolePaused();
  const t = useTranslations('timer');
  return (
    <span className="flex items-center gap-1.5">
      <span className={paused ? 'h-1.5 w-1.5 rounded-full bg-default-300' : 'polaris-live h-1.5 w-1.5 rounded-full bg-success'} />
      {paused ? t('paused') : children}
    </span>
  );
}
