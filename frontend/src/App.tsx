import { MotionConfig } from 'framer-motion';
import { subscribeMotionPreference } from './lib/motion-preference';
import { ThemeProvider } from 'next-themes';
import { lazy, Suspense, useEffect, useLayoutEffect, useRef, type ReactNode } from 'react';
import { Outlet, Route, Routes, useLocation, useNavigationType } from 'react-router';
import { ADMIN_PAGE_LOADERS } from './admin/page-loaders';
import { RequireAuth } from './auth/AuthContext';
import { MonitorFilterProvider } from './components/status-page/MonitorFilterContext';
import { ToastHost } from './components/ui/ToastHost';
import { ToastAlertBridge } from './components/ui/ToastAlertBridge';
import { OverflowTooltip } from './components/ui/OverflowTooltip';
import { IntlProvider } from './i18n/IntlProvider';
import { RouteError, RouteLoading } from './routes/RouteStates';
import { NotFoundRoute } from './routes/NotFoundRoute';
import { PublicPageRoute } from './routes/PublicPageRoute';
import { PublicAiModelDetail, PublicMonitorDetail, PublicStatusLayout, PublicStatusPage } from './routes/PublicStatusLayout';
import { PublicMaintenance } from './components/status-page/PublicMaintenance';

const LoginPage = lazy(() => import('./auth/LoginPage').then((module) => ({ default: module.LoginPage })));
const SetupPage = lazy(() => import('./auth/SetupPage').then((module) => ({ default: module.SetupPage })));
const AdminLayout = lazy(() => import('./admin/layout/AdminLayout').then((module) => ({ default: module.AdminLayout })));
const MonitorsPage = lazy(ADMIN_PAGE_LOADERS.monitors);
const IncidentsPage = lazy(ADMIN_PAGE_LOADERS.incidents);
const AgentsPage = lazy(ADMIN_PAGE_LOADERS.agents);
const AgentDetailPage = lazy(ADMIN_PAGE_LOADERS.agentDetail);
const AiPage = lazy(ADMIN_PAGE_LOADERS.ai);
const SubscriptionsPage = lazy(ADMIN_PAGE_LOADERS.subscriptions);
const GroupsPage = lazy(ADMIN_PAGE_LOADERS.groups);
const NotificationsPage = lazy(ADMIN_PAGE_LOADERS.notifications);
const ThemesPage = lazy(ADMIN_PAGE_LOADERS.themes);
const SettingsPage = lazy(ADMIN_PAGE_LOADERS.settings);
const ConsoleProviders = lazy(() =>
  import('./admin/layout/ConsoleProviders').then((module) => ({ default: module.ConsoleProviders })),
);

function guarded(node: ReactNode) {
  return (
    <RequireAuth>
      <Suspense fallback={<RouteLoading />}>{node}</Suspense>
    </RequireAuth>
  );
}

function ConsoleLayout() {
  return (
    <Suspense fallback={<RouteLoading />}>
      <ConsoleProviders>
        <Outlet />
      </ConsoleProviders>
    </Suspense>
  );
}

/** Reset new routes and restore public list positions when navigating back. */
function RouteScrollReset() {
  const location = useLocation();
  const navigationType = useNavigationType();
  const positions = useRef(new Map<string, { windowTop: number; consoleTop: number }>());
  const previous = useRef({ key: location.key, url: `${location.pathname}${location.search}`, pathname: location.pathname });

  useEffect(() => {
    if (!('scrollRestoration' in window.history)) return;
    const initial = window.history.scrollRestoration;
    window.history.scrollRestoration = 'manual';
    return () => { window.history.scrollRestoration = initial; };
  }, []);

  useLayoutEffect(() => {
    const url = `${location.pathname}${location.search}`;
    const prior = previous.current;
    if (prior.key === location.key && prior.url === url) return;

    // Filter, sort and view switches replace query parameters on the same page.
    // They must not reset or interfere with the reader's current scroll position.
    if (prior.pathname === location.pathname) {
      previous.current = { key: location.key, url, pathname: location.pathname };
      return;
    }

    const consoleScroller = document.querySelector<HTMLElement>('[data-console-scroll]');
    const current = { windowTop: window.scrollY, consoleTop: consoleScroller?.scrollTop ?? 0 };
    positions.current.set(prior.key, current);
    positions.current.set(`url:${prior.url}`, current);

    const restoreRequested = (location.state as { restoreScroll?: boolean } | null)?.restoreScroll === true;
    const saved = navigationType === 'POP'
      ? positions.current.get(location.key) ?? positions.current.get(`url:${url}`)
      : restoreRequested
        ? positions.current.get(`url:${url}`)
        : undefined;

    previous.current = { key: location.key, url, pathname: location.pathname };

    const apply = (position: { windowTop: number; consoleTop: number } | undefined) => {
      window.scrollTo({ top: position?.windowTop ?? 0, left: 0, behavior: 'instant' });
      consoleScroller?.scrollTo({ top: position?.consoleTop ?? 0, left: 0, behavior: 'instant' });
    };

    if (!saved || (saved.windowTop <= 0 && saved.consoleTop <= 0)) {
      apply(undefined);
      return;
    }

    // Restore in the same layout pass whenever the page is already tall enough,
    // so a cached list never paints one frame at its old top position first.
    const windowReady = saved.windowTop <= Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
    const consoleReady = !consoleScroller || saved.consoleTop <= Math.max(0, consoleScroller.scrollHeight - consoleScroller.clientHeight);
    if (windowReady && consoleReady) {
      apply(saved);
      return;
    }

    // Lazy public routes can initially be shorter than the saved position. A
    // premature scrollTo is clamped to zero, causing a brief top-of-page flash;
    // wait until the list has enough scroll range before restoring it.
    let frame = 0;
    let request = 0;
    const restoreWhenReady = () => {
      const ready = saved.windowTop <= Math.max(0, document.documentElement.scrollHeight - window.innerHeight)
        && (!consoleScroller || saved.consoleTop <= Math.max(0, consoleScroller.scrollHeight - consoleScroller.clientHeight));
      if (ready || frame >= 90) {
        apply(saved);
        return;
      }
      frame += 1;
      request = window.requestAnimationFrame(restoreWhenReady);
    };
    request = window.requestAnimationFrame(restoreWhenReady);
    return () => window.cancelAnimationFrame(request);
  }, [location.key, location.pathname, location.search, location.state, navigationType]);

  return null;
}

            <RouteScrollReset />

export function App({ httpStatus }: { httpStatus?: number }) {
  useEffect(() => subscribeMotionPreference(() => {}), []);
  return (
    <MotionConfig reducedMotion="never">
      <ThemeProvider attribute="class" defaultTheme="system" enableSystem storageKey="theme">
        <IntlProvider>
          <MonitorFilterProvider>
            <RouteScrollReset />
            {httpStatus === 404 ? <NotFoundRoute /> : httpStatus && httpStatus >= 500 ? <RouteError code="render" /> : <Routes>
              <Route element={<PublicMaintenance />}>
                <Route element={<PublicStatusLayout />}>
                  <Route path="/" element={<PublicStatusPage />} />
                  <Route path="/ai" element={<PublicStatusPage />} />
                  <Route path="/ai/:id" element={<PublicAiModelDetail />} />
                  <Route path="/status/:pageId" element={<PublicStatusPage />} />
                  <Route path="/monitor/:id" element={<PublicMonitorDetail />} />
                </Route>
                <Route path="/server" element={<PublicPageRoute />} />
                <Route path="/servers" element={<PublicPageRoute />} />
                <Route path="/server/:id" element={<PublicPageRoute />} />
                <Route path="*" element={<NotFoundRoute />} />
              </Route>

              <Route element={<ConsoleLayout />}>
                <Route
                  path="/setup"
                  element={<Suspense fallback={<RouteLoading />}><SetupPage /></Suspense>}
                />
                <Route
                  path="/login"
                  element={<Suspense fallback={<RouteLoading />}><LoginPage /></Suspense>}
                />
                <Route path="/admin" element={guarded(<AdminLayout />)}>
                  <Route index element={<MonitorsPage />} />
                  <Route path="incidents" element={<IncidentsPage />} />
                  <Route path="agents" element={<AgentsPage />} />
                  <Route path="agents/:id" element={<AgentDetailPage />} />
                  <Route path="ai/:channelId?" element={<AiPage />} />
                  <Route path="subscriptions" element={<SubscriptionsPage />} />
                  <Route path="subscriptions/new" element={<SubscriptionsPage />} />
                  <Route path="subscriptions/library" element={<SubscriptionsPage />} />
                  <Route path="subscriptions/library/:templateId" element={<SubscriptionsPage />} />
                  <Route path="subscriptions/:id" element={<SubscriptionsPage />} />
                  <Route path="groups" element={<GroupsPage />} />
                  <Route path="notifications" element={<NotificationsPage />} />
                  <Route path="themes" element={<ThemesPage />} />
                  <Route path="settings" element={<SettingsPage />} />
                  <Route path="*" element={<RouteError code="notFound" embedded />} />
                </Route>
              </Route>
            </Routes>}
            <ToastHost />
            <ToastAlertBridge />
            <OverflowTooltip />
          </MonitorFilterProvider>
        </IntlProvider>
      </ThemeProvider>
    </MotionConfig>
  );
}
