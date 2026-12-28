import { Popover, Dropdown } from '@/components/ui/MotionOverlays';
import { UnauthorizedError } from '@/api/errors';
import { useAuth } from '@/auth/AuthContext';
import { useAccountAvatar } from '@/auth/useAccountAvatar';
import { isAdminPreviewKind } from '@/config/preview-draft';
import { iconButtonClass } from '@/components/ui/Button';
import { ThemeSwitch } from '@/components/ui/ThemeSwitch';
import { LocaleSwitch } from '@/i18n/LocaleSwitch';
import { buildIconProxyUrl, resolveSiteIconUrl } from '@/lib/icon-proxy';
import { NAV_TRANSITION } from '@/lib/motion';
import { PROJECT_NAME } from '@/lib/project';
import '@/styles/console.css';
import '@fontsource-variable/geist';
import '@fontsource-variable/geist-mono';
import {
  Button,
  DropdownItem,
  DropdownMenu,
  DropdownSection,
  DropdownTrigger,
  PopoverContent,
  PopoverTrigger,
} from '@heroui/react';
import clsx from 'clsx';
import { LayoutGroup, motion } from 'framer-motion';
import { Activity, ArrowUpRight, Bell, ChevronDown, Loader2, LogOut, Search, Server, Sparkles, UserRound } from 'lucide-react';
import type { ReactNode } from 'react';
import { useEffect, useMemo, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import useSWR from 'swr';
import { toast } from '@/components/ui/ToastHost';
import { useTranslations } from 'use-intl';
import { useTimeAgo } from '../../hooks/useTimeAgo';
import { joinEvents } from '../components/event-presentation';
import { EventList } from '../components/EventList';
import { TimelineArt } from '../components/illustrations';
import { useEvents, useFleet, useOverview } from '../useConsoleData';
import { canWarmNavigation, warmPublicPage } from '@/routes/navigation-warmup';
import { ADMIN_PAGE_LOADERS, prefetchAdminPage } from '../page-loaders';
import { CommandPalette } from './CommandPalette';
import { ConsoleStatus } from './ConsoleStatus';
import { useConsoleNotifications } from './useConsoleNotifications';
import { navFor, type NavEntry } from './nav';
import { useNavigation } from './useNavigation';
import { useAiData } from '../ai/api';
import { bucketCounts } from '../ai/presentation';
import { settingsApi, siteIconApi } from '../settings/api';
import { usePresentation } from '../settings/presentation-api';

/** SWR key invalidated whenever site title/icon settings or uploaded icon change. / 站点标题、图标设置或上传图标变更时失效的 SWR 键。 */
export const CONSOLE_SITE_BRAND_KEY = 'console:site-brand';

/** Brand mark URL, cropped to its ink - built through the shared, versioned helper. / 品牌标记 URL 裁去留白，由共享版本化辅助函数生成。 */
const BRAND_ICON = buildIconProxyUrl(undefined, { tight: true });
/** Browser tab favicon URL, keeping standard canvas padding to match the public pages. / 浏览器标签页图标 URL，保留标准画布留白以与公开页一致。 */
const FAVICON_ICON = buildIconProxyUrl();

function useSiteBrand(): { title: string; icon: string; favicon: string } {
  const { data } = useSWR(
    CONSOLE_SITE_BRAND_KEY,
    async () => {
      const [settings, uploadedIcon] = await Promise.all([
        settingsApi.listSettings().catch(() => null),
        siteIconApi.read().catch(() => null),
      ]);
      const rawTitle = settings?.values?.['site.title'];
      const title = typeof rawTitle === 'string' && rawTitle.trim() ? rawTitle.trim() : PROJECT_NAME;
      const rawIcon = settings?.values?.['site.icon'];
      const configuredIcon = typeof rawIcon === 'string' && rawIcon.trim() ? rawIcon.trim() : '';
      const icon =
        uploadedIcon?.uploaded && uploadedIcon.dataUrl
          ? uploadedIcon.dataUrl
          : configuredIcon
            ? resolveSiteIconUrl({ icon: configuredIcon }, undefined, { tight: true })
            : BRAND_ICON;
      const favicon =
        uploadedIcon?.uploaded && uploadedIcon.dataUrl
          ? uploadedIcon.dataUrl
          : configuredIcon
            ? resolveSiteIconUrl({ icon: configuredIcon })
            : FAVICON_ICON;
      return { title, icon, favicon };
    },
    { revalidateOnFocus: false, shouldRetryOnError: false },
  );

  const brand = data ?? { title: PROJECT_NAME, icon: BRAND_ICON, favicon: FAVICON_ICON };

  useEffect(() => {
    const link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
    if (link && brand.favicon && link.getAttribute('href') !== brand.favicon) {
      link.setAttribute('href', brand.favicon);
    }
  }, [brand.favicon]);

  return brand;
}

/**
 * Console chrome: white canvas, top bar, nav column, and one inset page sheet.
 *
 * Chrome and content are separated by a single hairline edge rather than a grey
 * background, so the console stays white without its regions running together.
 * 以一条细线区分外壳和内容，而不是灰底。
 */
export function AdminShell({ children }: { children: ReactNode }) {
  const embeddedPreview = isAdminPreviewKind();
  const t = useTranslations('admin');
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const [paletteOpen, setPaletteOpen] = useState(false);
  const current = navFor(pathname);

  useEffect(() => setPaletteOpen(false), [pathname]);

  const overview = useOverview();
  const navigation = useNavigation();
  const fleet = useFleet();
  const ai = useAiData(navigation.some((entry) => entry.href === '/admin/ai'));

  /** A 401 from shared reads means the session ended; the guard only checks navigation. / 共享读取返回 401 表示会话结束；守卫只在导航时检查。 */
  useEffect(() => {
    const error = overview.error ?? fleet.error;
    if (error instanceof UnauthorizedError) {
      navigate('/login', { replace: true, state: { from: pathname } });
    }
  }, [overview.error, fleet.error, navigate, pathname]);

  // Ctrl/⌘+K from anywhere in the console. / 在控制台任意位置使用 Ctrl/⌘+K。
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setPaletteOpen((open) => !open);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Keep the first page responsive: one optional import per idle turn, never a startup burst.
  useEffect(() => {
    const queue = Object.values(ADMIN_PAGE_LOADERS);
    let stopped = false;
    let timer: number | undefined;
    let idle: number | undefined;
    const schedule = (ms: number) => {
      if (stopped || !queue.length || !canWarmNavigation()) return;
      timer = window.setTimeout(() => {
        if (window.requestIdleCallback) idle = window.requestIdleCallback(warm);
        else warm();
      }, ms);
    };
    const warm = () => {
      if (stopped || !canWarmNavigation()) return;
      const next = queue.shift();
      if (next) void next().then(() => schedule(450), () => schedule(900));
    };
    schedule(1200);
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      if (idle !== undefined) window.cancelIdleCallback?.(idle);
    };
  }, []);

  const counts = overview.data?.counts;
  const summary = fleet.data?.summary;
  const meta: Record<string, { n: number; alert: boolean } | undefined> = {
    '/admin': counts
      ? counts.down + counts.pending > 0
        ? { n: counts.down + counts.pending, alert: true }
        : { n: counts.total, alert: false }
      : undefined,
    '/admin/ai': ai.data
      ? (() => {
          const aiCounts = bucketCounts(ai.data.models);
          return aiCounts.down > 0 ? { n: aiCounts.down, alert: true } : { n: aiCounts.total, alert: false };
        })()
      : undefined,
    '/admin/agents': summary
      ? summary.offline > 0
        ? { n: summary.offline, alert: true }
        : { n: summary.total, alert: false }
      : undefined,
  };

  if (embeddedPreview) {
    return (
      <div className="polaris flex min-h-dvh flex-col bg-[var(--polaris-canvas)] pb-8 text-[var(--polaris-ink)]">
        {children}
      </div>
    );
  }

  return (
    <div className="polaris flex min-h-dvh flex-col bg-[var(--polaris-canvas)] text-[var(--polaris-ink)] lg:h-dvh lg:overflow-hidden">
      <TopBar searchOpen={paletteOpen} onSearch={() => setPaletteOpen(true)} />

      <div className="flex min-h-0 flex-1">
        <aside className="hidden w-[232px] shrink-0 flex-col lg:flex">
          <nav aria-label={t('brand')} className="polaris-scrollbar flex-1 overflow-y-auto px-3 pt-1 pb-3">
            <RailLinks current={current} meta={meta} />
          </nav>
          <RailFooter lastCheck={overview.data?.monitors} />
        </aside>

        <main data-console-scroll className="polaris-sheet polaris-scrollbar relative flex min-w-0 flex-1 flex-col lg:mr-2 lg:mb-2 lg:overflow-y-auto lg:rounded-2xl">
          {children}
        </main>
      </div>

      <nav aria-label={t('brand')} className="polaris-mobile-nav fixed inset-x-0 bottom-0 z-40 border-t border-[var(--polaris-line)] bg-[var(--polaris-canvas)]/95 px-2 pt-2 backdrop-blur-md lg:hidden">
        <LayoutGroup id="console-mobile-nav">
        <ul className="mx-auto grid w-full max-w-screen-sm gap-1" style={{ gridTemplateColumns: `repeat(${navigation.length}, minmax(0, 1fr))` }}>
          {navigation.map((entry) => {
            const active = current?.href === entry.href;
            const Icon = entry.icon;
            const badge = meta[entry.href];
            return (
              <li key={entry.href} className="min-w-0">
                <Link
                  to={entry.href}
                  title={t(entry.labelKey)}
                  aria-label={badge?.alert ? `${t(entry.labelKey)} ${badge.n}` : t(entry.labelKey)}
                  aria-current={active ? 'page' : undefined}
                  onPointerEnter={() => prefetchAdminPage(entry.href)}
                  onFocus={() => prefetchAdminPage(entry.href)}
                  onTouchStart={() => prefetchAdminPage(entry.href)}
                  className={clsx(
                    'polaris-nav-link relative flex min-h-14 min-w-0 flex-col items-center justify-center gap-1 rounded-xl px-1 text-[12px] leading-4 transition-colors',
                    'portrait:min-h-12 portrait:gap-0 portrait:[&>.truncate]:hidden',
                    active ? 'font-semibold text-[var(--polaris-ink)]' : 'text-[var(--polaris-ink-3)] hover:bg-[var(--polaris-hover)] hover:text-[var(--polaris-ink)]',
                  )}
                >
                  {active ? (
                    <motion.span
                      aria-hidden="true"
                      initial={false}
                      layoutId="console-mobile-active"
                      transition={NAV_TRANSITION}
                      className="absolute inset-0 rounded-xl bg-[var(--polaris-active)]"
                    />
                  ) : null}
                  <span className="relative flex h-5 w-5 items-center justify-center">
                    <Icon size={19} strokeWidth={active ? 2.1 : 1.7} aria-hidden="true" />
                    {badge?.alert ? <span className="polaris-num absolute -top-1 -right-2 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-danger px-0.5 text-[12px] leading-none font-semibold text-white">{badge.n > 99 ? '99+' : badge.n}</span> : null}
                  </span>
                  <span className="polaris-mobile-nav-label relative w-full truncate text-center">{t(entry.labelKey)}</span>
                </Link>
              </li>
            );
          })}
        </ul>
        </LayoutGroup>
      </nav>

      <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} />
    </div>
  );
}

// Match the shared theme and language triggers. / 与主题、语言开关共用方形按钮样式。
const TOPBAR_TILE = iconButtonClass({ size: 'sm', variant: 'ghost', className: 'polaris-topbar-icon' });

/** Top bar: mark, system state, operator controls. / 顶栏：图标、系统状态、操作控件。 */
function TopBar({ searchOpen, onSearch }: { searchOpen: boolean; onSearch: () => void }) {
  const t = useTranslations('admin');
  const brand = useSiteBrand();
  // Keep the status island desktop-only so the icon row fits on phones.
  // 状态岛仅在桌面展示，为手机上的单行操作按钮留出空间。
  return (
    <header className="sticky top-0 z-40 flex h-14 shrink-0 items-center gap-2 bg-[var(--polaris-canvas)]/90 px-3 backdrop-blur-md sm:px-4 lg:static lg:grid lg:grid-cols-[1fr_auto_1fr] lg:gap-3 lg:bg-transparent lg:backdrop-blur-none">
      <Link to="/admin" aria-label={brand.title} className="flex min-w-0 items-center gap-2.5 justify-self-start rounded-lg">
        <span className="inline-flex size-8 shrink-0 items-center justify-center">
          <img src={brand.icon} alt="" width={22} height={22} className="h-[22px] w-[22px] object-contain" />
        </span>
        <span className="polaris-admin-brand-title truncate text-[14px] font-semibold tracking-[-0.02em]">{brand.title}</span>
      </Link>

      <div className="hidden min-w-0 justify-center lg:flex">
        <ConsoleStatus />
      </div>

      <div className="ml-auto flex shrink-0 items-center justify-self-end gap-1.5 lg:ml-0 [&_svg]:size-[17px]">
        <button
          type="button"
          onClick={onSearch}
          aria-haspopup="dialog"
          aria-expanded={searchOpen}
          className={TOPBAR_TILE}
          aria-label={t('console.search')}
          aria-keyshortcuts="Control+k Meta+k"
          title={`${t('console.search')} (Ctrl/⌘ K)`}
        >
          <Search size={17} aria-hidden="true" />
        </button>
        <PublicPageLauncher />
        <EventsBell />
        <ThemeSwitch radius="md" />
        <LocaleSwitch />
        <AccountMenu />
      </div>
    </header>
  );
}

/** Nav sections; the active fill slides and the right edge may carry a count. / 导航分区；活动填充滑动，右侧可显示计数。 */
function RailLinks({
  current,
  meta,
}: {
  current: NavEntry | undefined;
  meta: Record<string, { n: number; alert: boolean } | undefined>;
}) {
  const navigation = useNavigation();
  const t = useTranslations('admin');
  const sections: Array<NavEntry['section']> = ['monitor', 'configure'];

  return (
    <LayoutGroup id="console-rail">
      {sections.map((section) => (
        <div key={section} className="mb-1">
          <p className="px-2.5 pt-4 pb-1.5 text-[12px] text-[var(--polaris-ink-4)]">
            {t(section === 'monitor' ? 'console.sectionMonitor' : 'console.sectionConfigure')}
          </p>
          <ul className="flex flex-col gap-px">
            {navigation.filter((entry) => entry.section === section).map((entry) => {
              const active = current?.href === entry.href;
              const Icon = entry.icon;
              const badge = meta[entry.href];
              return (
                <li key={entry.href}>
                  <Link
                    to={entry.href}
                    aria-current={active ? 'page' : undefined}
                    onPointerEnter={() => prefetchAdminPage(entry.href)}
                    onFocus={() => prefetchAdminPage(entry.href)}
                    className={clsx(
                      'polaris-nav-link group relative flex h-8 items-center gap-2.5 rounded-lg px-2.5 text-[13.5px] transition-colors',
                      active
                        ? 'font-medium text-[var(--polaris-ink)]'
                        : 'text-[var(--polaris-ink-2)] hover:bg-[var(--polaris-hover)] hover:text-[var(--polaris-ink)]',
                    )}
                  >
                    {active ? (
                      <motion.span
                        aria-hidden="true"
                        initial={false}
                        layoutId="console-rail-active"
                        className="absolute inset-0 rounded-lg bg-[var(--polaris-active)]"
                        transition={NAV_TRANSITION}
                      />
                    ) : null}
                    <Icon
                      size={16}
                      className={clsx(
                        'relative shrink-0 transition-colors',
                        active ? 'text-[var(--polaris-ink)]' : 'text-[var(--polaris-ink-4)] group-hover:text-[var(--polaris-ink-2)]',
                      )}
                    />
                    <span className="relative truncate">{t(entry.labelKey)}</span>
                    {badge ? (
                      <span
                        className={clsx(
                          'polaris-num relative ml-auto flex items-center gap-1.5 text-[12px]',
                          badge.alert ? 'font-semibold text-danger-600' : 'text-[var(--polaris-ink-4)]',
                        )}
                      >
                        {badge.alert ? <span className="h-1.5 w-1.5 rounded-full bg-danger" /> : null}
                        {badge.n}
                      </span>
                    ) : null}
                  </Link>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </LayoutGroup>
  );
}

/** The foot of the column: the cadence and the last check. / 导航列底部显示检查间隔和上次检查时间。 */
function RailFooter({ lastCheck }: { lastCheck: Array<{ checked_at: number }> | undefined }) {
  const t = useTranslations('admin');
  const ago = useTimeAgo();
  const newest = useMemo(
    () => (lastCheck ?? []).reduce((max, row) => Math.max(max, row.checked_at || 0), 0),
    [lastCheck],
  );

  return (
    <div className="border-t border-[var(--polaris-line)] px-3 py-3">
      <div className="flex items-center gap-2 px-2.5 text-[11.5px] text-[var(--polaris-ink-4)]">
        <span className="polaris-live h-1.5 w-1.5 rounded-full bg-success" />
        <span className="truncate">
          {t('console.cadence')}
          {newest ? ` · ${ago(newest)}` : ''}
        </span>
      </div>
    </div>
  );
}

/** Direct top-bar link (plus dropdown when multiple public pages are enabled). / 顶栏公开页直达入口（启用多个公开页时附带下拉切换）。 */
function PublicPageLauncher() {
  const t = useTranslations('admin');
  const { pathname } = useLocation();
  const config = usePresentation().data?.config;
  const agentEnabled = config?.agentEnabled === true;
  const aiEnabled = config?.aiEnabled === true;
  const domains = config?.domains;

  const pages = useMemo(() => {
    const activeDomains = agentEnabled || aiEnabled ? (domains ?? []) : [];
    const currentHost = typeof window !== 'undefined' ? window.location.hostname.toLowerCase().replace(/\.$/, '') : '';
    const currentDomain = currentHost ? activeDomains.find((entry) => entry.hostname === currentHost) : undefined;
    let monitorPage: { href: string; display: string } | null = { href: '/', display: '/' };
    if (currentDomain && currentDomain.page !== 'monitor') {
      const monitorDomain = activeDomains.find((entry) => entry.page === 'monitor');
      monitorPage = monitorDomain && typeof window !== 'undefined'
        ? { href: `${window.location.protocol}//${monitorDomain.hostname}${window.location.port ? `:${window.location.port}` : ''}/`, display: monitorDomain.hostname }
        : null;
    }
    const list: Array<{ kind: 'monitor' | 'agent' | 'ai'; href: string; display: string; label: string; icon: typeof Activity }> = [];
    if (monitorPage) list.push({ kind: 'monitor', ...monitorPage, label: t('presentation.monitorPage'), icon: Activity });
    if (agentEnabled) {
      const href = currentDomain?.page === 'agent' ? '/' : '/servers';
      list.push({ kind: 'agent', href, display: href, label: t('presentation.agentPage'), icon: Server });
    }
    if (aiEnabled) {
      const href = currentDomain?.page === 'ai' ? '/' : '/ai';
      list.push({ kind: 'ai', href, display: href, label: t('presentation.aiPage'), icon: Sparkles });
    }
    return list.length ? list : [{ kind: 'monitor' as const, href: '/', display: '/', label: t('presentation.monitorPage'), icon: Activity }];
  }, [agentEnabled, aiEnabled, domains, t]);

  const primary = useMemo(() => {
    if (pathname.startsWith('/admin/agents') && agentEnabled) {
      return pages.find((page) => page.kind === 'agent') ?? pages[0];
    }
    if (pathname.startsWith('/admin/ai') && aiEnabled) {
      return pages.find((page) => page.kind === 'ai') ?? pages[0];
    }
    return pages[0];
  }, [pathname, agentEnabled, aiEnabled, pages]);

  const multiple = pages.length > 1;
  const label = multiple ? primary.label : t('nav.viewStatus');
  const directLink = (
    <Link
      to={primary.href}
      onPointerEnter={() => warmPublicPage(primary.href)}
      onFocus={() => warmPublicPage(primary.href)}
      onTouchStart={() => warmPublicPage(primary.href)}
      rel="noopener noreferrer"
      aria-label={label}
      title={`${label} (${primary.href})`}
      className={clsx(TOPBAR_TILE, multiple && 'max-md:hidden')}
    >
      <ArrowUpRight size={17} aria-hidden="true" />
    </Link>
  );
  if (!multiple) return directLink;

  const menu = (
    <DropdownMenu aria-label={t('nav.viewStatus')}>
      {pages.map((page) => {
        const Icon = page.icon;
        return (
          <DropdownItem
            key={page.href}
            href={page.href}
            onHoverStart={() => warmPublicPage(page.href)}
            onFocus={() => warmPublicPage(page.href)}
            onPressStart={() => warmPublicPage(page.href)}
            rel="noopener noreferrer"
            startContent={<Icon size={15} className="shrink-0 text-[var(--polaris-ink-3)]" />}
            endContent={
              <span className="inline-flex items-center gap-1 font-mono text-[11px] text-[var(--polaris-ink-4)]">
                {!page.display.startsWith('/') && page.display}
                <ArrowUpRight size={12} aria-hidden="true" />
              </span>
            }
            className={page.href === primary.href ? 'font-medium' : undefined}
          >
            {page.label}
          </DropdownItem>
        );
      })}
    </DropdownMenu>
  );

  return (
    <>
      {directLink}
      <Dropdown placement="bottom-end">
        <DropdownTrigger>
          <button
            type="button"
            aria-label={t('nav.viewStatus')}
            title={t('nav.viewStatus')}
            className={TOPBAR_TILE}
          >
            <ArrowUpRight size={17} className="md:hidden" aria-hidden="true" />
            <ChevronDown size={17} className="max-md:hidden" aria-hidden="true" />
          </button>
        </DropdownTrigger>
        {menu}
      </Dropdown>
    </>
  );
}

/** Bell: latest status changes; the dot tracks the newest seen event per browser. / 铃铛：最新状态变化；圆点按浏览器记录最新已读事件。 */
function EventsBell() {
  const t = useTranslations('admin');
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const events = useEvents(30);
  const overview = useOverview();
  const [open, setOpen] = useState(false);
  useEffect(() => setOpen(false), [pathname]);
  const notifications = useConsoleNotifications();

  const rows = useMemo(
    () => joinEvents(events.data?.events ?? [], overview.data?.monitors ?? []).slice(0, 8),
    [events.data, overview.data],
  );
  const newest = rows.reduce((max, row) => Math.max(max, row.id), 0);
  const unread = newest > notifications.seen && !notifications.muted;

  const markSeen = () => {
    notifications.markSeen(newest);
  };

  return (
    <Popover
      placement="bottom-end"
      isOpen={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) markSeen();
      }}
      offset={10}
    >
      <PopoverTrigger>
        <Button
          isIconOnly
          variant="light"
          radius="md"
          className={clsx(TOPBAR_TILE, 'relative')}
          title={unread ? t('console.eventsUnread') : t('console.events')}
          aria-label={unread ? t('console.eventsUnread') : t('console.events')}
        >
          <Bell size={17} aria-hidden="true" />
          {unread ? (
            <span className="absolute top-1 right-1 h-1.5 w-1.5 rounded-full bg-[var(--polaris-accent)] ring-1 ring-[var(--polaris-card)]" />
          ) : null}
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-[23rem] max-w-[calc(100vw-2rem)] p-0">
        <div className="w-full">
          <div className="flex items-center gap-2 border-b border-[var(--polaris-line)] px-4 py-3">
            <p className="text-[13px] font-semibold">{t('console.events')}</p>
            <span className="polaris-num text-[12px] text-[var(--polaris-ink-4)]">{rows.length || ''}</span>
            <button
              type="button"
              onClick={() => {
                markSeen();
                setOpen(false);
                const target = document.getElementById('settings-events');
                if (target) target.scrollIntoView({ block: 'start' });
                void navigate('/admin/settings#settings-events');
              }}
              className="ml-auto text-[12px] font-medium text-[var(--polaris-ink-2)] hover:text-[var(--polaris-ink)] hover:underline"
            >
              {t('console.viewAll')}
            </button>
          </div>
          {events.data === undefined && !events.error ? (
            <div className="flex justify-center py-8">
              <Loader2 size={18} className="animate-spin text-[var(--polaris-ink-4)]" />
            </div>
          ) : events.error && events.data === undefined ? (
            <div role="alert" className="space-y-2 px-4 py-5 text-small text-danger">
              <p>{t('settings.eventsLoadFailed')}</p>
              <Button size="sm" variant="light" onPress={() => void events.mutate()}>{t('action.retry')}</Button>
            </div>
          ) : rows.length === 0 ? (
            <div className="flex flex-col items-center px-6 py-8 text-center">
              <TimelineArt />
              <p className="mt-3 text-[12.5px] text-[var(--polaris-ink-3)]">{t('console.eventsEmpty')}</p>
            </div>
          ) : (
            <EventList
              dense
              rows={rows}
              className="max-h-[22rem] overflow-y-auto p-1.5"
              onPick={(row) => {
                setOpen(false);
                if (row.monitor) navigate(`/admin?monitor=${encodeURIComponent(row.monitor_id)}`);
              }}
            />
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}

/** Account menu: identity and sign-out. / 账号菜单：身份和退出。 */
function AccountMenu() {
  const t = useTranslations('admin');
  const navigate = useNavigate();
  const { session, logout } = useAuth();
  const [busy, setBusy] = useState(false);
  const { data: avatar } = useAccountAvatar();
  const [failedAvatar, setFailedAvatar] = useState<string | null>(null);
  const avatarUrl = avatar?.url;

  const username = session?.user?.username ?? '';

  async function handleLogout() {
    setBusy(true);
    try {
      await logout();
      // A full navigation: it discards every cached response and all in-memory
      // state belonging to the signed-out session.
      // 完整页面导航会丢弃已退出会话的全部缓存响应和内存状态。
      window.location.href = '/login';
    } catch {
      toast.error(t('account.logoutFailed'));
      setBusy(false);
    }
  }

  if (!username) return null;

  return (
    <Dropdown placement="bottom-end">
      <DropdownTrigger>
        <button
          type="button"
          aria-label={t('account.signedInAs', { name: username })}
          title={t('account.signedInAs', { name: username })}
          className={TOPBAR_TILE}
        >
          {avatarUrl && avatarUrl !== failedAvatar ? (
            <img key={avatarUrl} src={avatarUrl} alt="" width={24} height={24}
              className="size-6 shrink-0 rounded-[5px] object-cover" onError={() => setFailedAvatar(avatarUrl)} />
          ) : <UserRound size={17} aria-hidden="true" />}
        </button>
      </DropdownTrigger>
      <DropdownMenu aria-label={t('account.signedInAs', { name: username })} variant="flat" itemClasses={{ base: 'gap-3 px-3', wrapper: 'flex-1' }}>
        <DropdownSection showDivider>
          <DropdownItem
            key="identity"
            isReadOnly
            className="cursor-default opacity-100"
            startContent={<UserRound size={15} className="shrink-0 text-[var(--polaris-ink-4)]" />}
            description={t('console.role')}
          >
            {username}
          </DropdownItem>
        </DropdownSection>
        <DropdownSection>
          <DropdownItem
            key="avatar"
            startContent={<UserRound size={15} className="shrink-0 text-[var(--polaris-ink-4)]" />}
            onPress={() => {
              const account = document.getElementById('settings-account');
              if (account) account.scrollIntoView({ block: 'start' });
              else void navigate('/admin/settings#settings-account');
            }}
          >
            {t('account.avatarChange')}
          </DropdownItem>
          <DropdownItem
            key="logout"
            className="text-danger"
            color="danger"
            startContent={busy ? <Loader2 className="shrink-0 animate-spin" size={15} /> : <LogOut className="shrink-0" size={15} />}
            onPress={() => void handleLogout()}
            isDisabled={busy}
          >
            {busy ? t('account.loggingOut') : t('account.logout')}
          </DropdownItem>
        </DropdownSection>
      </DropdownMenu>
    </Dropdown>
  );
}

