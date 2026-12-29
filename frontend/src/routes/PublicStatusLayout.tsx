import { MonitorJumpProvider } from '@/components/monitor/MonitorJumpLink';
import { PublicPending } from '@/components/status-page/PageNavButtons';
import { ApiError } from '@/api/errors';
import { PageConfigProvider } from '@/components/context/PageConfigContext';
import { PresentationViewContext, usePresentationView } from '@/components/context/PresentationViewContext';
import { CustomLayoutBlock } from '@/components/layout/CustomLayoutBlocks';
import { LayoutBlockWrapper } from '@/components/layout/LayoutBlockWrapper';
import { MonitorDataPreload } from '@/components/status-page/MonitorDataPreload';
import { StatusPage, type StatusPageLayoutAdapter } from '@/components/status-page/StatusPage';
import { StatusPageShell } from '@/components/status-page/StatusPageShell';
import { toPageConfig } from '@/config/api';
import { usePreviewInteraction } from '@/config/preview-draft';
import { usePublicConfig } from '@/config/usePublicConfig';
import { useLocale } from '@/i18n/IntlProvider';
import { applyDefaultTheme } from '@/lib/browser-preferences';
import { isCustomBlockType, normalizePageLayout } from '@/lib/page-layout';
import { useTheme } from 'next-themes';
import { lazy, Suspense, useEffect, useMemo } from 'react';
import { Outlet, useParams, useSearchParams } from 'react-router';
import { RouteError, RouteLoading } from './RouteStates';

const PublicServersPage = lazy(() =>
  import('@/components/servers/PublicServersPage').then((module) => ({ default: module.PublicServersPage })),
);
const MonitorDetailContent = lazy(() =>
  import('@/components/monitor/MonitorDetailContent').then((module) => ({ default: module.MonitorDetailContent })),
);
const AiModelDetailContent = lazy(() =>
  import('@/components/ai/AiModelDetailContent').then((module) => ({ default: module.AiModelDetailContent })),
);

function usePublicPageId() {
  const { pageId } = useParams<{ pageId?: string }>();
  const [searchParams] = useSearchParams();
  return pageId ?? searchParams.get('pageId') ?? undefined;
}

/** Shared shell for status, monitor-detail and AI-detail routes so the header stays mounted across navigation. */
export function PublicStatusLayout() {
  const pageId = usePublicPageId();
  const { data, error, refresh, isValidating, key } = usePublicConfig(pageId); // keep config key stable for context
  const { setTheme } = useTheme();
  const { applyDefaultLocale } = useLocale();

  useEffect(() => {
    if (!data || data.presentation.kind === 'monitor') return;
    applyDefaultTheme(data.presentation.colorMode, setTheme);
    const controller = new AbortController();
    void applyDefaultLocale(data.presentation.locale, controller.signal).catch(() => undefined);
    return () => controller.abort();
  }, [data?.presentation.kind, data?.presentation.colorMode, data?.presentation.locale, setTheme, applyDefaultLocale]);

  if (!data) {
    return error instanceof ApiError && error.status === 404
      ? <RouteError code="notFound" />
      : error
        ? <RouteError code="render" error={error} onRetry={() => { void refresh().catch(() => undefined); }} />
        : <PublicPending />;
  }
  if (!data.presentation.configured || !data.presentation.enabled) return <RouteError code="notFound" />;
  const config = toPageConfig(data);

  if (data.presentation.kind === 'agent') {
    return (
      <PresentationViewContext.Provider value={data.presentation}>
        <Suspense fallback={<PublicPending />}>
          <PublicServersPage config={data} configError={error} configRefreshing={isValidating} onRefreshConfig={refresh} />
        </Suspense>
      </PresentationViewContext.Provider>
    );
  }

  return (
    <PageConfigProvider initialConfig={config} configKey={key}>
      <PresentationViewContext.Provider value={data.presentation}>
        <MonitorJumpProvider enabled={data.presentation.kind !== 'ai'}>
          <StatusPageShell>
            {data.presentation.kind !== 'ai' ? <MonitorDataPreload pageId={config.pageId} /> : null}
            <Suspense fallback={<RouteLoading embedded />}>
              <Outlet />
            </Suspense>
          </StatusPageShell>
        </MonitorJumpProvider>
      </PresentationViewContext.Provider>
    </PageConfigProvider>
  );
}

export function PublicStatusPage() {
  const presentation = usePresentationView();
  const aiOnly = presentation?.kind === 'ai';
  const target = aiOnly ? 'ai' : 'monitor';
  const preview = usePreviewInteraction(target);

  const layoutAdapter = useMemo<StatusPageLayoutAdapter>(() => {
    const normalized = normalizePageLayout(target, preview.draft?.pageLayout ?? presentation?.pageLayout);
    return {
      blocks: normalized.list?.blocks ?? [],
      isPreview: preview.isPreview,
      isCustomBlock: isCustomBlockType,
      renderCustomBlock: (block) => <CustomLayoutBlock block={block} isPreview={preview.isPreview} />,
      wrapBlock: (block, label, children, options) => (
        <LayoutBlockWrapper
          key={block.id}
          block={block}
          label={label}
          collapsible={options?.collapsible}
          className={options?.className}
          isPreview={preview.isPreview}
          selectedBlockId={preview.selectedBlockId}
          hoveredBlockId={preview.hoveredBlockId}
          onSelectBlock={preview.selectBlock}
        >
          {children}
        </LayoutBlockWrapper>
      ),
    };
  }, [target, presentation?.pageLayout, preview.draft?.pageLayout, preview.isPreview, preview.selectedBlockId, preview.hoveredBlockId, preview.selectBlock]);

  if (!presentation) return <RouteLoading />;
  return <StatusPage key={presentation.kind} aiOnly={aiOnly} layout={layoutAdapter} />;
}

export function PublicMonitorDetail() {
  const { id } = useParams<{ id: string }>();
  return <MonitorDetailContent monitorId={id ?? ''} />;
}

export function PublicAiModelDetail() {
  const { id } = useParams<{ id: string }>();
  return <AiModelDetailContent modelId={id ?? ''} />;
}
