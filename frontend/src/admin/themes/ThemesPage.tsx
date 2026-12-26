import { useEffect, useRef, useState } from 'react';
import { Button, Skeleton } from '@heroui/react';
import { Activity, ArrowUpRight, Bot, Cpu, Eye, Monitor, Palette, RotateCcw, Server, SlidersHorizontal } from 'lucide-react';
import { useNavigate, useSearchParams } from 'react-router';
import { useTranslations } from 'use-intl';
import { UnauthorizedError } from '@/api/errors';
import { useApiErrorMessage } from '@/api/useApiErrorMessage';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { toast } from '@/components/ui/ToastHost';
import type { LayoutTargetKey } from '@/lib/page-layout';
import type { PageKind, PresentationState } from '../../../../shared/presentation';
import { Panel } from '../components/Panel';
import { AdminPage } from '../layout/AdminPage';
import { usePresentation } from '../settings/presentation-api';
import { saveThemePage, themesApi } from './api';
import { editableTargets, ThemeEditor } from './ThemeEditor';
import { ThemePreviewFrame } from './ThemePreviewFrame';
import type { ThemePreview } from './types';

const publicPages = [
  { target: 'monitor', icon: Monitor, label: 'monitorBoard' },
  { target: 'agent', icon: Server, label: 'serverBoard' },
  { target: 'ai', icon: Bot, label: 'aiBoard' },
] as const;

export function ThemesPage() {
  const t = useTranslations('admin.themes');
  const p = useTranslations('admin.presentation');
  const apiErrorMessage = useApiErrorMessage();
  const navigate = useNavigate();
  const login = () => navigate('/login', { replace: true, state: { from: '/admin/themes' } });
  const { data, error, mutate } = usePresentation();
  const [params, setParams] = useSearchParams();
  const [editing, setEditing] = useState<LayoutTargetKey | null>(null);
  const [pending, setPending] = useState<{ kind: PageKind; base: PresentationState } | null>(null);
  const [busy, setBusy] = useState(false);
  const restoring = useRef(false);
  const [preview, setPreview] = useState<ThemePreview | null>(null);
  const [previewBusy, setPreviewBusy] = useState<string | null>(null);
  const previewRequest = useRef(0);

  useEffect(() => {
    if (!data || (!params.has('editor') && !params.has('tab'))) return;
    const target = editableTargets(data.config).find((item) => item === params.get('editor'));
    if (target) setEditing(target);
    const next = new URLSearchParams(params);
    next.delete('editor');
    next.delete('tab');
    setParams(next, { replace: true });
  }, [data, params, setParams]);

  async function openPreview(short: string, versionKey: string, theme: string) {
    const request = ++previewRequest.current;
    setPreviewBusy(`${short}:${versionKey}:${theme}`);
    try {
      const result = await themesApi.preview(short, versionKey, theme);
      if (request === previewRequest.current) setPreview(result);
    } catch (error) {
      if (request !== previewRequest.current) return;
      if (error instanceof UnauthorizedError) login();
      else toast.error(apiErrorMessage(error));
    } finally {
      if (request === previewRequest.current) setPreviewBusy(null);
    }
  }

  async function restore() {
    if (!pending || restoring.current) return;
    restoring.current = true;
    setBusy(true);
    const { kind, base } = pending;
    try {
      await saveThemePage(base, kind, { theme: null, themeOptions: {} });
      toast.success(t('restoredToast', { page: p(kind) }));
    } catch (reason) {
      toast.error(apiErrorMessage(reason));
      void mutate().catch(() => undefined);
    } finally {
      restoring.current = false;
      setBusy(false);
      setPending(null);
    }
  }

  const targets = data ? editableTargets(data.config) : [];
  const adminPanels: Array<{ target: LayoutTargetKey; label: string; icon: typeof Activity }> = [
    { target: 'admin_monitors', label: t('layoutEditor.targetAdminMonitors'), icon: Activity },
    { target: 'admin_agents', label: t('layoutEditor.targetAdminAgents'), icon: Server },
    { target: 'admin_agent_detail', label: t('layoutEditor.targetAdminAgentDetail'), icon: Cpu },
    ...(data?.config.aiEnabled
      ? [{ target: 'admin_ai' as const, label: t('layoutEditor.targetAdminAi'), icon: Bot }]
      : []),
  ];

  return (
    <AdminPage
      title={t('title')}
      description={t('studio.subtitle')}
      actions={
        <Button size="sm" color="primary" startContent={<SlidersHorizontal size={14} />}
          isDisabled={!data || busy} onPress={() => setEditing(targets[0])}>
          {t('studio.openEditor')}
        </Button>
      }
    >
      {error ? (
        <Panel>
          <p role="alert" className="text-small text-danger">{apiErrorMessage(error)}</p>
          <Button size="sm" variant="light" onPress={() => void mutate()}>{p('retry')}</Button>
        </Panel>
      ) : null}
      {!data ? (error ? null : <Skeleton className="h-56 rounded-xl" />) : (
        <section className="flex flex-col gap-5">
          {/* Public Pages / 公开展示页 */}
          <div className="flex flex-col gap-3">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h2 className="flex items-center gap-2 text-[14px] font-semibold text-[var(--polaris-ink)]">
                <Palette size={15} className="text-[var(--polaris-ink-3)]" />
                {t('studio.publicPages')}
              </h2>
              <span className="text-[12px] text-[var(--polaris-ink-4)]">
                {t('studio.publicPagesHint')}
              </span>
            </div>

            <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,19rem),1fr))] gap-4">
              {publicPages.map((definition) => (
                <VersionRow
                  key={definition.target}
                  definition={definition}
                  presentation={data}
                  busy={busy}
                  previewBusy={previewBusy}
                  onEdit={() => setEditing(definition.target)}
                  onPreview={openPreview}
                  onReset={() => {
                    previewRequest.current++;
                    setPreviewBusy(null);
                    setPending({ kind: definition.target, base: data });
                  }}
                />
              ))}
            </div>
          </div>

          {/* Admin Panels / 后台管理面板 */}
          <div className="flex flex-col gap-3">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h2 className="flex items-center gap-2 text-[14px] font-semibold text-[var(--polaris-ink)]">
                <SlidersHorizontal size={15} className="text-[var(--polaris-ink-3)]" />
                {t('studio.adminPanels')}
              </h2>
              <span className="text-[12px] text-[var(--polaris-ink-4)]">
                {t('studio.adminPanelsHint')}
              </span>
            </div>

            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
              {adminPanels.map(({ target, label, icon: PanelIcon }) => (
                <button
                  key={target}
                  type="button"
                  disabled={busy}
                  onClick={() => setEditing(target)}
                  className="polaris-card group flex items-center justify-between gap-3 px-3.5 py-3 text-left transition-colors hover:border-[var(--polaris-line-strong)] hover:bg-[var(--polaris-well)]/50 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <span className="flex min-w-0 items-center gap-2.5">
                    <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-[var(--polaris-line-soft)] bg-[var(--polaris-well)] text-[var(--polaris-ink-3)] transition-colors group-hover:text-[var(--polaris-ink)]">
                      <PanelIcon size={15} />
                    </span>
                    <span className="truncate text-[13px] font-medium text-[var(--polaris-ink)]">
                      {label}
                    </span>
                  </span>
                  <ArrowUpRight
                    size={14}
                    className="shrink-0 text-[var(--polaris-ink-4)] transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:text-[var(--polaris-ink)]"
                  />
                </button>
              ))}
            </div>
          </div>
        </section>
      )}
      {editing ? (
        <ThemeEditor initialTarget={editing} onClose={() => setEditing(null)} />
      ) : null}
      {preview ? <ThemePreviewFrame preview={preview} onClose={() => setPreview(null)} /> : null}
      {pending ? (
        <ConfirmDialog
          isOpen
          title={t('restoreBuiltIn')}
          description={t('restoreConfirm', { page: p(pending.kind) })}
          cancelLabel={t('cancel')}
          confirmLabel={t('restoreBuiltIn')}
          busy={busy}
          onConfirm={() => void restore()}
          onClose={() => setPending(null)}
        />
      ) : null}
    </AdminPage>
  );
}

function VersionRow({ definition, presentation, busy, previewBusy, onEdit, onPreview, onReset }: {
  definition: typeof publicPages[number];
  presentation: PresentationState;
  busy: boolean;
  previewBusy: string | null;
  onEdit: () => void;
  onPreview: (short: string, version: string, theme: string) => Promise<void>;
  onReset: () => void;
}) {
  const t = useTranslations('admin.themes');
  const p = useTranslations('admin.presentation');
  const { target: kind, icon: Icon, label } = definition;
  const { config } = presentation;
  if ((kind === 'agent' && !config.agentEnabled) || (kind === 'ai' && !config.aiEnabled)) return null;
  const page = config.pages[kind];
  const { theme } = page;
  const themeLabel = theme ? t('studio.customThemeBadge') : p('builtIn');

  return (
    <div
      className="polaris-card group flex flex-col gap-3.5 p-4 transition-colors hover:border-[var(--polaris-line-strong)]"
    >
      <PageWireframe kind={kind} custom={!!theme} />

      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <Icon size={15} className="shrink-0 text-[var(--polaris-ink-3)]" />
          <h3 className="truncate text-[14px] font-semibold text-[var(--polaris-ink)]">
            {t(label)}
          </h3>
        </div>
        <span
          className={
            'shrink-0 truncate max-w-[140px] rounded-full border px-2 py-0.5 text-[11px] font-medium ' +
            (theme
              ? 'border-primary/25 bg-primary/10 text-primary'
              : 'border-[var(--polaris-line)] bg-[var(--polaris-well)] text-[var(--polaris-ink-3)]')
          }
          title={themeLabel}
        >
          {themeLabel}
        </span>
      </div>

      {theme ? (
        <p className="break-all text-[12px] text-[var(--polaris-ink-2)]">
          {theme.short} · {theme.theme} · {theme.version}
        </p>
      ) : null}
      <div className="mt-auto flex flex-wrap items-center gap-1.5 border-t border-[var(--polaris-line-soft)] pt-3">
        {theme ? (
          <>
            <Button
              size="sm"
              variant="light"
              startContent={<Eye size={13} />}
              isDisabled={busy}
              isLoading={previewBusy === `${theme.short}:${theme.version}:${theme.theme}`}
              onPress={() => void onPreview(theme.short, theme.version, theme.theme)}
            >
              {t('previewPage')}
            </Button>
            <Button
              size="sm"
              variant="light"
              isDisabled={busy}
              onPress={() => {
                const link = document.createElement('a');
                const file = new Blob([JSON.stringify({ kind, page }, null, 2)], { type: 'application/json' });
                link.href = URL.createObjectURL(file);
                link.download = `${kind}-${theme.short}.json`;
                link.click();
                window.setTimeout(() => URL.revokeObjectURL(link.href), 1000);
              }}
            >
              {t('exportSettings')}
            </Button>
            <Button
              size="sm"
              variant="light"
              startContent={<RotateCcw size={13} />}
              isDisabled={busy}
              onPress={onReset}
            >
              {t('restoreBuiltIn')}
            </Button>
          </>
        ) : (
          <>
            <Button
              size="sm"
              variant="flat"
              className="h-7 px-2.5 text-[12px] font-medium"
              startContent={<SlidersHorizontal size={13} />}
              isDisabled={busy}
              onPress={onEdit}
            >
              {t('studio.editCanvas')}
            </Button>
            <Button
              as="a"
              size="sm"
              variant="light"
              className="h-7 px-2 text-[12px]"
              href={`${kind === 'agent' ? '/servers' : kind === 'ai' ? '/ai' : '/'}?preview=${kind}`}
              target="_blank"
              rel="noopener noreferrer"
              startContent={<Eye size={13} />}
            >
              {t('previewPage')}
            </Button>
          </>
        )}
      </div>
    </div>
  );
}

/** 极简微型页面骨架示意，区分监控状态页、机器展示页与 AI 展示页。 / Minimalist miniature wireframe preview per public page kind. */
function PageWireframe({ kind, custom }: { kind: PageKind; custom: boolean }) {
  const accent = custom
    ? 'bg-secondary/75'
    : kind === 'monitor'
      ? 'bg-emerald-500/80'
      : kind === 'agent'
        ? 'bg-sky-500/80'
        : 'bg-violet-500/80';

  return (
    <div
      aria-hidden="true"
      className="relative flex h-24 w-full flex-col justify-between overflow-hidden rounded-lg border border-[var(--polaris-line-soft)] bg-[var(--polaris-canvas)] p-2.5"
    >
      {/* Top bar */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <span className={`h-2 w-2 rounded-full ${accent}`} />
          <span className="h-1.5 w-12 rounded-full bg-[var(--polaris-ink)]/20" />
        </div>
        <span className="h-1.5 w-6 rounded-full bg-[var(--polaris-ink)]/10" />
      </div>

      {/* Body skeleton by kind */}
      {kind === 'monitor' ? (
        <div className="flex flex-col gap-1.5">
          {[0, 1, 2].map((row) => (
            <div key={row} className="flex items-center gap-1.5">
              <span className="h-1.5 w-8 rounded-full bg-[var(--polaris-ink)]/15" />
              <div className="flex flex-1 gap-0.5">
                {Array.from({ length: 12 }).map((_, idx) => (
                  <span
                    key={idx}
                    className={`h-2.5 flex-1 rounded-[2px] ${idx === 9 && row === 1 ? 'bg-amber-400/75' : 'bg-emerald-500/45'}`}
                  />
                ))}
              </div>
            </div>
          ))}
        </div>
      ) : kind === 'agent' ? (
        <div className="grid grid-cols-3 gap-1.5">
          {[0, 1, 2].map((card) => (
            <div
              key={card}
              className="flex flex-col gap-1 rounded border border-[var(--polaris-line-soft)] bg-[var(--polaris-card)] p-1.5"
            >
              <span className="h-1.5 w-7 rounded-full bg-[var(--polaris-ink)]/20" />
              <span className="h-1 w-full rounded-full bg-sky-500/35" />
              <span className="h-1 w-3/4 rounded-full bg-emerald-500/35" />
            </div>
          ))}
        </div>
      ) : (
        <div className="flex flex-col gap-1.5">
          <div className="grid grid-cols-2 gap-1.5">
            {[0, 1].map((card) => (
              <div
                key={card}
                className="flex items-center justify-between rounded border border-[var(--polaris-line-soft)] bg-[var(--polaris-card)] px-1.5 py-1"
              >
                <span className="h-1.5 w-8 rounded-full bg-[var(--polaris-ink)]/20" />
                <span className="h-2 w-4 rounded-sm bg-violet-500/45" />
              </div>
            ))}
          </div>
          <div className="h-3 w-full rounded border border-[var(--polaris-line-soft)] bg-[var(--polaris-card)] px-1.5 py-1">
            <span className="block h-1 w-2/3 rounded-full bg-violet-500/35" />
          </div>
        </div>
      )}
    </div>
  );
}
