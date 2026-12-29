import { AUTH_CHANGED_EVENT, AUTH_SYNC_KEY } from '@/auth/session-events';
import { SESSION_EXPIRED_EVENT } from '@/api/errors';
import type { Monitor } from '@/types/monitor';
import { ArrowUpRight } from 'lucide-react';
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { useTranslations } from 'use-intl';
import { monitorJumpUrl, monitorJumpVisibility } from '../../../../shared/monitor-jump';
import { createMonitorJumpSession, type MonitorJumpLinks } from './monitor-jump-session';

const EMPTY_LINKS: MonitorJumpLinks = new Map();
const MonitorJumpContext = createContext<MonitorJumpLinks>(EMPTY_LINKS);

/** Stable provider tree: toggling authorization never remounts the public shell. */
export function MonitorJumpProvider({ children, enabled = true }: { children: ReactNode; enabled?: boolean }) {
  const [scope, setScope] = useState<{ enabled: boolean; generation: number; links: MonitorJumpLinks }>(() => ({ enabled, generation: 0, links: EMPTY_LINKS }));
  // Reset during render, before descendants can observe a prior enabled lifecycle.
  if (scope.enabled !== enabled) setScope({ enabled, generation: scope.generation + 1, links: EMPTY_LINKS });
  const generation = scope.generation;
  useEffect(() => {
    if (!enabled || scope.enabled !== enabled) return;
    const session = createMonitorJumpSession((path, init) => fetch(path, init), links => {
      setScope(previous => previous.enabled && previous.generation === generation ? { ...previous, links } : previous);
    });
    const refresh = () => { void session.refresh(); };
    const expired = () => session.clear();
    const changed = (event: Event) => {
      if ((event as CustomEvent<{ signedOut?: boolean }>).detail?.signedOut) session.clear();
      else refresh();
    };
    const storage = (event: StorageEvent) => {
      if (event.key !== AUTH_SYNC_KEY) return;
      try {
        if (JSON.parse(event.newValue ?? '{}').signedOut === true) { session.clear(); return; }
      } catch { /* Unknown invalidation still requires a fresh probe. */ }
      refresh();
    };
    const visible = () => { if (document.visibilityState === 'visible') refresh(); else session.clear(); };
    window.addEventListener(AUTH_CHANGED_EVENT, changed);
    window.addEventListener(SESSION_EXPIRED_EVENT, expired);
    window.addEventListener('storage', storage);
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', visible);
    // One batch per 50s only for an authorized visible shell; the 10s request
    // deadline bounds expiry detection to at most 60s without per-card probes.
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible' && session.isAuthenticated()) refresh();
    }, 50000);
    refresh();
    return () => {
      window.clearInterval(timer);
      session.dispose();
      window.removeEventListener(AUTH_CHANGED_EVENT, changed);
      window.removeEventListener(SESSION_EXPIRED_EVENT, expired);
      window.removeEventListener('storage', storage);
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', visible);
    };
  }, [enabled, generation]);
  return <MonitorJumpContext.Provider value={scope.enabled === enabled && enabled ? scope.links : EMPTY_LINKS}>{children}</MonitorJumpContext.Provider>;
}

export function monitorJumpHref(monitor: Pick<Monitor, 'id' | 'type' | 'jump_url' | 'jump_visibility'>, links: MonitorJumpLinks): string | null {
  if (monitor.type !== 'http') return null;
  // Never fall back to the redacted public monitor.url (even for administrators).
  const publicUrl = monitorJumpVisibility(monitor.jump_visibility) === 'public' ? monitorJumpUrl(monitor.jump_url) : null;
  return publicUrl ?? monitorJumpUrl(links.get(monitor.id));
}

export function MonitorJumpLink({ monitor }: { monitor: Monitor }) {
  const links = useContext(MonitorJumpContext);
  const t = useTranslations();
  const href = monitorJumpHref(monitor, links);
  if (!href) return null;
  const label = t('node.openTarget', { name: monitor.name });
  return (
    <a
      href={href}
      aria-label={label}
      title={label}
      referrerPolicy="no-referrer"
      rel="noopener noreferrer"
      onClick={event => event.stopPropagation()}
      className="relative z-20 -my-3 -mr-2 inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-[var(--polaris-ink-3)] transition-colors hover:bg-[var(--polaris-hover)] hover:text-[var(--polaris-ink)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
    >
      <ArrowUpRight size={17} aria-hidden="true" />
    </a>
  );
}
