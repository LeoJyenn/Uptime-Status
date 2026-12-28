import { requestJson } from '@/api/client';
import { warmPublic } from '@/api/public-warm';
import { ADMIN_PAGE_LOADERS } from '@/admin/page-loaders';
import { publicConfigKey, type PublicConfigResponse } from '@/config/api';
import { prefetchSWRKey, SWR_KEYS } from '@/components/status-page/useStatusPageData';
import { warmConsoleMessages } from '@/i18n/IntlProvider';
import type { Locale } from '@/i18n/config';

export function canWarmNavigation() {
  const connection = (navigator as Navigator & {
    connection?: { saveData?: boolean; effectiveType?: string };
  }).connection;
  return !document.hidden && navigator.onLine !== false && !connection?.saveData
    && !['slow-2g', '2g', '3g'].includes(connection?.effectiveType ?? '')
    && !new URLSearchParams(window.location.search).has('preview');
}

export function warmConsole(locale: Locale) {
  if (!canWarmNavigation()) return;
  // Code and translations only. Authentication still runs on navigation.
  void Promise.allSettled([
    warmConsoleMessages(locale),
    import('@/admin/layout/ConsoleProviders'),
    import('@/admin/layout/AdminLayout'),
    ADMIN_PAGE_LOADERS.monitors(),
  ]);
}

export function warmFleet() {
  void import('@/components/servers/useServerData')
    .then(m => { if (canWarmNavigation()) return m.prefetchServerData('/api/public/servers'); })
    .catch(() => undefined);
}

function warmMachines(target: URL) {
  void import('@/components/servers/PublicServersPage').catch(() => undefined);
  void import('@/components/servers/useServerData')
    .then(m => { if (canWarmNavigation()) return m.prefetchServerData('/api/public/servers', 15_000, target); })
    .catch(() => undefined);
}

export function warmPublicPage(href: string) {
  if (!canWarmNavigation()) return;
  const target = new URL(href, window.location.origin);
  if (target.origin !== window.location.origin || target.searchParams.has('preview')) return;
  const path = target.pathname;
  if (!['/', '/ai', '/servers', '/server'].includes(path)) return;
  const machines = path === '/servers' || path === '/server';
  if (machines) warmMachines(target);
  const page = machines ? undefined : target.searchParams.get('pageId') ?? undefined;
  const key = publicConfigKey(page, target);
  void warmPublic(key, async () => {
    const config = await requestJson<PublicConfigResponse>(key);
    const view = config.presentation;
    if (canWarmNavigation() && view?.configured && view.enabled) {
      // The root may itself serve AI or machines. Never copy the source view/pageId.
      if (view.kind === 'agent') {
        if (!machines) warmMachines(target);
      } else if (view.kind === 'monitor' || view.aiEnabled) {
        const feed = view.kind === 'ai' ? SWR_KEYS.AI : SWR_KEYS.MONITOR;
        void prefetchSWRKey(feed(config.pageId, target), { ttlMs: 3000 });
      }
    }
    return config;
  }, 3000);
}
