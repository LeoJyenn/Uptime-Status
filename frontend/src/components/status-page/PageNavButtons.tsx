import { RouteLoading } from '@/routes/RouteStates';
import { PublicStickyHeader } from './PublicStickyHeader';
import { ThemeSwitch } from '@/components/ui/ThemeSwitch';
import { LocaleSwitch } from '@/i18n/LocaleSwitch';
import { usePresentationView } from '@/components/context/PresentationViewContext';
import { iconButtonClass } from '@/components/ui/Button';
import { useLocale } from '@/i18n/IntlProvider';
import { canWarmNavigation as canWarm, warmConsole, warmFleet, warmPublicPage } from '@/routes/navigation-warmup';
import { Bot, Globe, LogIn, Server } from 'lucide-react';
import { createContext, useContext, useEffect, useLayoutEffect, useRef, type ReactNode } from 'react';
import { Link as RouterLink, useLocation } from 'react-router';
import { useTranslations } from 'use-intl';

// Keep only navigation availability, never the previous page, theme or feed.
type Links = { agentEnabled: boolean; aiEnabled: boolean };
const LastLinks = createContext<{ current: Links | null } | null>(null);

export function PublicNavigation({ children }: { children: ReactNode }) {
  const links = useRef<Links | null>(null);
  return <LastLinks.Provider value={links}>{children}</LastLinks.Provider>;
}

export function PublicPending() {
  const links = useContext(LastLinks)?.current;
  const t = useTranslations();
  if (!links || new URLSearchParams(window.location.search).has('preview')) return <RouteLoading />;
  return (
    <div className="polaris flex min-h-dvh flex-col bg-[var(--polaris-canvas)]">
      <PublicStickyHeader>
        <div className="mx-auto flex h-14 w-full max-w-[1120px] items-center gap-3 px-4 sm:px-6">
          <span className="polaris-shimmer h-5 w-28 min-w-0 rounded-md" aria-hidden="true" />
          <nav aria-label={t('navbar.mobileNav')} className="ml-auto flex items-center gap-0.5 text-[var(--polaris-ink-3)] [&_button]:h-8 [&_button]:w-8 [&_button]:min-w-8 [&_svg]:h-[17px] [&_svg]:w-[17px]">
            <ThemeSwitch radius="md" />
            <LocaleSwitch />
            <PageNavButtons pending={links} />
          </nav>
        </div>
      </PublicStickyHeader>
      <RouteLoading embedded />
    </div>
  );
}

/**
 * Header shortcuts between the three public pages: status, machines and AI
 * models. Machine/AI entries follow their public-page switches; the current
 * page is highlighted so any page can reach the other two.
 *
 * 页头三页快捷入口：状态页、机器页与 AI 页。机器/AI 入口遵循各自公开页开关，
 * 当前页高亮，任意一页都能跳到另外两页。
 */
export function PageNavButtons({ pending }: { pending?: Links } = {}) {
  const t = useTranslations();
  const { locale } = useLocale();
  const presentation = usePresentationView();
  const { pathname } = useLocation();
  const last = useContext(LastLinks);
  const kind = pending ? (pathname.startsWith('/server') ? 'agent' : pathname.startsWith('/ai') ? 'ai' : 'monitor') : presentation?.kind;
  const agentEnabled = (pending ?? presentation)?.agentEnabled === true;
  const aiEnabled = (pending ?? presentation)?.aiEnabled === true;
  useLayoutEffect(() => {
    if (last && !pending) last.current = { agentEnabled, aiEnabled };
  }, [last, pending, agentEnabled, aiEnabled]);
  const onServers = kind === 'agent';
  useEffect(() => {
    if (pending || !agentEnabled || onServers || !canWarm()) return;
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
  }, [pending, agentEnabled, onServers]);
  const entries = [
    { to: '/', label: t('navbar.statusPage'), icon: <Globe size={17} />, active: kind === 'monitor', show: true, prefetch: () => warmPublicPage('/') },
    { to: '/servers', label: t('navbar.servers'), icon: <Server size={17} />, active: onServers, show: agentEnabled, prefetch: () => warmPublicPage('/servers') },
    { to: '/ai', label: t('navbar.aiModels'), icon: <Bot size={17} />, active: kind === 'ai', show: aiEnabled, prefetch: () => warmPublicPage('/ai') },
    { to: '/admin', label: t('navbar.adminLogin'), icon: <LogIn size={17} />, active: pathname === '/login' || pathname === '/setup' || pathname.startsWith('/admin'), show: true, prefetch: () => warmConsole(locale) },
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
          onPointerEnter={entry.active ? undefined : entry.prefetch}
          onFocus={entry.active ? undefined : entry.prefetch}
          onTouchStart={entry.active ? undefined : entry.prefetch}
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
