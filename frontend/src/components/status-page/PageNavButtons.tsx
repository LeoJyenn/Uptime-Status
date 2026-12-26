import { usePresentationView } from '@/components/context/PresentationViewContext';
import { iconButtonClass } from '@/components/ui/Button';
import { prefetchSWRKey } from './useStatusPageData';
import { Bot, Globe, LogIn, Server } from 'lucide-react';
import { useEffect } from 'react';
import { Link as RouterLink, useLocation } from 'react-router';
import { useTranslations } from 'use-intl';

function canWarm() {
  const connection = (navigator as Navigator & {
    connection?: { saveData?: boolean; effectiveType?: string };
  }).connection;
  return !document.hidden && navigator.onLine !== false && !connection?.saveData
    && !['slow-2g', '2g', '3g'].includes(connection?.effectiveType ?? '')
    && !new URLSearchParams(window.location.search).has('preview');
}
function prefetchPublicView(view: 'agent' | 'ai') {
  const url = new URL('/api/public/config', window.location.origin);
  url.searchParams.set('view', view);
  void prefetchSWRKey(url.href);
}
function warmFleet() {
  void import('@/components/servers/useServerData')
    .then(m => m.prefetchServerData('/api/public/servers')).catch(() => undefined);
}
function prefetchServersPage() {
  if (!canWarm()) return;
  prefetchPublicView('agent');
  warmFleet();
  // Reserve the larger server and chart bundles for navigation intent.
  void import('@/components/servers/PublicServersPage').catch(() => undefined);
}
function prefetchAiPage() { if (canWarm()) prefetchPublicView('ai'); }

/**
 * Header shortcuts between the three public pages: status, machines and AI
 * models. Machine/AI entries follow their public-page switches; the current
 * page is highlighted so any page can reach the other two.
 *
 * 页头三页快捷入口：状态页、机器页与 AI 页。机器/AI 入口遵循各自公开页开关，
 * 当前页高亮，任意一页都能跳到另外两页。
 */
export function PageNavButtons() {
  const t = useTranslations();
  const presentation = usePresentationView();
  const { pathname } = useLocation();
  const kind = presentation?.kind;
  const agentEnabled = presentation?.agentEnabled === true;
  const onServers = kind === 'agent' || pathname === '/servers' || pathname === '/server' || pathname.startsWith('/server/');
  useEffect(() => {
    if (!agentEnabled || onServers || !canWarm()) return;
    let idle: number | undefined;
    let delay: number | undefined;
    const warm = () => { if (canWarm()) warmFleet(); };
    const afterLoad = () => {
      delay = window.setTimeout(() => {
        if (window.requestIdleCallback) idle = window.requestIdleCallback(warm);
        else warm();
      }, 1800);
    };
    if (document.readyState === 'complete') afterLoad();
    else window.addEventListener('load', afterLoad, { once: true });
    return () => {
      window.removeEventListener('load', afterLoad);
      window.clearTimeout(delay);
      if (idle !== undefined) window.cancelIdleCallback?.(idle);
    };
  }, [agentEnabled, onServers]);
  const entries = [
    { to: '/', label: t('navbar.statusPage'), icon: <Globe size={17} />, active: kind === 'monitor' || pathname === '/' || pathname.startsWith('/status/'), show: true },
    { to: '/servers', label: t('navbar.servers'), icon: <Server size={17} />, active: onServers, show: presentation?.agentEnabled === true, prefetch: prefetchServersPage },
    { to: '/ai', label: t('navbar.aiModels'), icon: <Bot size={17} />, active: kind === 'ai' || pathname === '/ai' || pathname.startsWith('/ai/'), show: presentation?.aiEnabled === true, prefetch: prefetchAiPage },
    { to: '/login', label: t('navbar.adminLogin'), icon: <LogIn size={17} />, active: pathname === '/login' || pathname === '/setup' || pathname.startsWith('/admin'), show: true },
  ];
  return (
    <>
      {entries.filter((entry) => entry.show).map((entry) => (
        <RouterLink
          key={entry.to}
          to={entry.to}
          aria-label={entry.label}
          title={entry.label}
          aria-current={entry.active ? 'page' : undefined}
          onPointerEnter={!entry.active && 'prefetch' in entry ? entry.prefetch : undefined}
          onFocus={!entry.active && 'prefetch' in entry ? entry.prefetch : undefined}
          onTouchStart={!entry.active && 'prefetch' in entry ? entry.prefetch : undefined}
          className={iconButtonClass({
            size: 'sm',
            className: entry.active ? 'bg-[var(--polaris-active)] !text-[var(--polaris-ink)]' : undefined,
          })}
        >
          {entry.icon}
        </RouterLink>
      ))}
    </>
  );
}
