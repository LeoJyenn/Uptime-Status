import { Modal, Select } from '@/components/ui/MotionOverlays';
import { Segmented } from '@/components/ui/Segmented';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  Button,
  Input,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
  SelectItem,
  Slider,
  Switch,
  Textarea,
  Tooltip,
} from '@heroui/react';
import clsx from 'clsx';
import {
  AlertTriangle,
  Bot,
  ChevronDown,
  ExternalLink,
  LayoutDashboard,
  Monitor,
  RotateCcw,
  Server,
} from 'lucide-react';
import { useBlocker } from 'react-router';
import { useTranslations } from 'use-intl';
import { useApiErrorMessage } from '@/api/useApiErrorMessage';
import { ApiError } from '@/api/errors';
import {
  PREVIEW_DRAFT_MESSAGE,
  PREVIEW_HOVER_BLOCK_MESSAGE,
  PREVIEW_READY_MESSAGE,
  PREVIEW_SELECT_BLOCK_MESSAGE,
  type PreviewDraft,
} from '@/config/preview-draft';
import {
  extractPageLayoutFromThemeOptions,
  isAdminPanelTarget,
  normalizePageLayout,
  targetViews,
  validatePageLayout,
  type LayoutTargetKey,
  type LayoutViewKey,
  type PageLayoutConfig,
} from '@/lib/page-layout';
import {
  builtinThemeOptions,
  resolveBuiltinPageView,
  validateBuiltinThemeOptions,
} from '../../../../shared/builtin-theme';
import { HEAD_CODE_MAX_BYTES, CONTENT_HTML_MAX_BYTES, utf8Length } from '../../../../shared/presentation';
import type { PageKind, PageSettings, PresentationConfig } from '../../../../shared/presentation';
import { usePresentation } from '../settings/presentation-api';
import { savePanelLayout, saveThemePage, useEditorPanels } from './api';
import { useAiData } from '../ai/api';
import { useFleet, useOverview } from '../useConsoleData';
import { IconTile } from '../components/IconTile';
import { LayoutBlocksPanel } from './LayoutBlocksPanel';
import { ThemeColorOption } from './ThemeColorOption';
import type { ThemeOption } from './types';

type Viewport = 'desktop' | 'tablet' | 'mobile';

const VIEWPORT_WIDTH: Record<Viewport, number | null> = { desktop: null, tablet: 820, mobile: 390 };

// One allowlist for URL entry, the header action and the editor switcher.
export function editableTargets(config: PresentationConfig): LayoutTargetKey[] {
  const targets: LayoutTargetKey[] = [];
  if (!config.pages.monitor.theme) targets.push('monitor');
  if (config.agentEnabled && !config.pages.agent.theme) targets.push('agent');
  if (config.aiEnabled && !config.pages.ai.theme) targets.push('ai');
  targets.push('admin_monitors', 'admin_agents', 'admin_agent_detail');
  if (config.aiEnabled) targets.push('admin_ai');
  return targets;
}

function stripPageLayout(options: Record<string, unknown>): Record<string, unknown> {
  const next = { ...options };
  delete next.pageLayout;
  return next;
}

// 左侧整合主题编辑与可视化积木编排，右侧实时预览前后台页面；未保存的更改只作用于预览。
// Unified theme & visual page layout editor on the left with a live preview on the right.
export function ThemeEditor({
  initialTarget,
  onClose,
}: {
  initialTarget: LayoutTargetKey;
  onClose: () => void;
}) {
  const t = useTranslations('admin.themes');
  const p = useTranslations('admin.presentation');
  const message = useApiErrorMessage();
  const presentation = usePresentation();
  const panelLayouts = useEditorPanels();
  const fleet = useFleet(true);
  const overview = useOverview(true);
  const aiData = useAiData(presentation.data?.config?.aiEnabled === true);

  const [activeTarget, setActiveTarget] = useState<LayoutTargetKey>(initialTarget);
  const [activeView, setActiveView] = useState<LayoutViewKey>(() => targetViews(initialTarget)[0]);
  const [layoutSectionOpen, setLayoutSectionOpen] = useState(true);
  const [selectedBlockId, setSelectedBlockId] = useState<string | null>(null);
  const [hoveredBlockId, setHoveredBlockId] = useState<string | null>(null);
  const [viewport, setViewport] = useState<Viewport>('desktop');

  const isAdminPanel = isAdminPanelTarget(activeTarget);
  const publicKind: PageKind = isAdminPanel ? 'agent' : (activeTarget as PageKind);

  const availableTargets = presentation.data ? editableTargets(presentation.data.config) : [];
  const available = availableTargets.includes(activeTarget);
  const source = isAdminPanel ? panelLayouts.data : presentation.data;
  const serverDraft = useMemo(() => {
    const page: PageSettings = source && 'config' in source
      ? source.config.pages[publicKind] : { theme: null, themeOptions: {} };
    const layout = source && 'layouts' in source ? source.layouts[activeTarget]
      : extractPageLayoutFromThemeOptions(page.themeOptions);
    return {
      values: stripPageLayout(page.themeOptions), headCode: page.headCode ?? '', contentHtml: page.contentHtml ?? '',
      pageLayout: normalizePageLayout(activeTarget, layout),
    };
  }, [source, activeTarget, publicKind]);
  // Follow SWR until the first edit, then pin both the fields and their revision.
  type Fields = typeof serverDraft;
  const [local, setLocal] = useState<{
    base: NonNullable<typeof source>; original: Fields; fields: Fields;
  } | null>(null);
  const { values, headCode, contentHtml, pageLayout } = local?.fields ?? serverDraft;
  const dirty = local !== null;
  const conflicted = !available || (dirty && local.base.revision !== source?.revision);
  const [saving, setSaving] = useState(false);
  const writing = useRef(false);
  const [error, setError] = useState<unknown>(null);
  const [success, setSuccess] = useState(false);
  const [pending, setPending] = useState<LayoutTargetKey | 'close' | null>(null);
  const blocker = useBlocker(dirty || saving);
  const blocked = blocker.state === 'blocked';
  useEffect(() => {
    if (!dirty && !saving) return;
    function warn(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = '';
    }
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty, saving]);
  const options = useMemo<ThemeOption[]>(() => builtinThemeOptions(publicKind).map((option) => ({
    ...option,
    label: t(`builtinOptions.${option.key}`),
    choiceLabels: option.choices
      ? Object.fromEntries(option.choices.map((choice) => [choice, t(`builtinChoices.${choice}`)]))
      : undefined,
  })), [publicKind, t]);

  const contentValid = isAdminPanel || (utf8Length(headCode) <= HEAD_CODE_MAX_BYTES && utf8Length(contentHtml) <= CONTENT_HTML_MAX_BYTES);
  const optionsValid = validatePageLayout(pageLayout, activeTarget) &&
    (isAdminPanel || validateBuiltinThemeOptions(publicKind, values));
  const canSave = dirty && !conflicted && contentValid && optionsValid;

  function edit(update: (fields: Fields) => Fields) {
    if (writing.current || !source || (!available && !local)) return;
    setLocal((current) => {
      const draft = current ?? { base: source, original: serverDraft, fields: serverDraft };
      const fields = update(draft.fields);
      return JSON.stringify(fields) === JSON.stringify(draft.original) ? null : { ...draft, fields };
    });
    setSuccess(false);
  }

  function change(key: string, value: unknown) {
    edit((fields) => {
      const next = { ...fields.values, [key]: value };
      if (value === undefined) delete next[key];
      return { ...fields, values: next };
    });
  }

  function leave(next: LayoutTargetKey | 'close') {
    if (writing.current || next === activeTarget) return;
    if (dirty) setPending(next);
    else proceed(next);
  }

  function cancel() {
    if (blocked) blocker.reset();
    setPending(null);
  }

  function proceed(next: LayoutTargetKey | 'close' | null) {
    setPending(null);
    setLocal(null);
    if (blocked) {
      blocker.proceed();
      onClose();
    } else if (next === 'close') onClose();
    else if (next) {
      setActiveTarget(next);
      setActiveView(targetViews(next)[0]);
      setSelectedBlockId(null);
      setHoveredBlockId(null);
      lastValid.current = null;
      setError(null);
      setSuccess(false);
    }
  }

  async function save(andLeave = false) {
    if (writing.current || !local || !canSave) return;
    writing.current = true;
    setSaving(true);
    setError(null);
    try {
      if ('layouts' in local.base) {
        await savePanelLayout(local.base, activeTarget, pageLayout);
      } else {
        await saveThemePage(local.base, publicKind, {
          ...local.base.config.pages[publicKind],
          themeOptions: { ...values, pageLayout }, headCode, contentHtml,
        });
      }
      setLocal(null);
      setSuccess(true);
      if (andLeave) proceed(pending);
    } catch (reason) {
      setError(reason);
      if (andLeave) cancel();
      if (reason instanceof ApiError && reason.status === 409) {
        void (isAdminPanel ? panelLayouts : presentation).mutate().catch(() => undefined);
      }
    } finally {
      writing.current = false;
      setSaving(false);
    }
  }

  // A navigation requested during a normal save waits for its result.
  useEffect(() => {
    if (!saving && !dirty && blocker.state === 'blocked') {
      blocker.proceed();
      onClose();
    }
  }, [blocker, dirty, saving, onClose]);

  const lastValid = useRef<{
    values: Record<string, unknown>;
    headCode: string;
    contentHtml: string;
    pageLayout: PageLayoutConfig;
  } | null>(null);
  if (optionsValid && contentValid) {
    lastValid.current = { values, headCode, contentHtml, pageLayout };
  }
  const draft = lastValid.current ?? { values, headCode, contentHtml, pageLayout };

  const sampleServerId = useMemo(() => {
    const list = fleet.data?.agents ?? [];
    const pub = list.find((item) => item.is_public === 1 && item.active) ?? list[0];
    return pub?.id ?? null;
  }, [fleet.data?.agents]);

  const sampleMonitorId = useMemo(() => {
    const list = overview.data?.monitors ?? [];
    const pub = list.find((item) => item.is_public === 1 && item.active === 1) ?? list[0];
    return pub ? String(pub.num_id) : null;
  }, [overview.data?.monitors]);

  const sampleAiModelId = useMemo(() => {
    const list = aiData.data?.models ?? [];
    const pub = list.find((item) => item.isPublic && item.enabled) ?? list[0];
    return pub?.id ?? null;
  }, [aiData.data?.models]);

  const previewUrl = useMemo(() => {
    if (activeTarget === 'admin_agents') return '/admin/agents?preview=admin_agents';
    if (activeTarget === 'admin_agent_detail') {
      const firstId = fleet.data?.agents?.[0]?.id;
      return firstId
        ? `/admin/agents/${encodeURIComponent(firstId)}?preview=admin_agent_detail`
        : '/admin/agents?preview=admin_agent_detail';
    }
    if (activeTarget === 'admin_monitors') return '/admin?preview=admin_monitors';
    if (activeTarget === 'admin_ai') return '/admin/ai?preview=admin_ai';
    if (activeTarget === 'agent') {
      if (activeView === 'detail' && sampleServerId) {
        return `/server/${encodeURIComponent(sampleServerId)}?preview=agent`;
      }
      return '/servers?preview=agent';
    }
    if (activeTarget === 'ai') {
      if (activeView === 'detail' && sampleAiModelId) {
        return `/ai/${encodeURIComponent(sampleAiModelId)}?preview=ai`;
      }
      return '/ai?preview=ai';
    }
    if (activeView === 'detail' && sampleMonitorId) {
      return `/monitor/${encodeURIComponent(sampleMonitorId)}?preview=monitor`;
    }
    return '/?preview=monitor';
  }, [activeTarget, activeView, fleet.data?.agents, sampleServerId, sampleMonitorId, sampleAiModelId]);

  const targetLabel = (target: LayoutTargetKey) => {
    if (target === 'monitor') return t('monitorBoard');
    if (target === 'agent') return t('serverBoard');
    if (target === 'ai') return t('aiBoard');
    if (target === 'admin_monitors') return t('layoutEditor.targetAdminMonitors');
    if (target === 'admin_agent_detail') return t('layoutEditor.targetAdminAgentDetail');
    if (target === 'admin_ai') return t('layoutEditor.targetAdminAi');
    return t('layoutEditor.targetAdminAgents');
  };

  const PageIcon = activeTarget === 'monitor'
    ? Monitor
    : activeTarget === 'ai'
      ? Bot
      : isAdminPanelTarget(activeTarget)
        ? LayoutDashboard
        : Server;

  const width = VIEWPORT_WIDTH[viewport];
  const layoutMode = values.layout ?? options.find((option) => option.key === 'layout')?.default;
  const views = targetViews(activeTarget);
  const appearanceOptions = options.filter((option) =>
    !option.key.startsWith('show') && !(option.key === 'columns' && layoutMode === 'list'),
  );
  const displayOptions = options.filter((option) => option.key.startsWith('show'));

  const handleSelectBlockFromPreview = useCallback((blockId: string) => {
    setSelectedBlockId(blockId);
    setLayoutSectionOpen(true);
  }, []);

  const hasCustomCode = Boolean(headCode.trim() || contentHtml.trim());

  const switching = !blocked && pending && pending !== 'close';
  const conflict = conflicted || (error instanceof ApiError && error.status === 409);
  const loadError = isAdminPanel ? panelLayouts.error : presentation.error;
  const targets = available ? availableTargets : [activeTarget, ...availableTargets];
  return (
    <>
    <Modal isOpen size="full" hideCloseButton onClose={() => leave('close')} isDismissable={false} isKeyboardDismissDisabled={saving || !!pending || blocked} classNames={{ base: 'm-0 rounded-none bg-[var(--polaris-canvas)]' }}>
      <ModalContent>
        <div className="flex h-dvh min-h-0 flex-col">
          <header className="flex flex-wrap items-center gap-3 border-b border-[var(--polaris-line)] bg-[var(--polaris-card)] px-4 py-2.5 sm:px-5">
            <IconTile icon={<PageIcon />} size="sm" />
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
              <div className="min-w-0">
                <h2 className="truncate text-[15px] font-semibold text-[var(--polaris-ink)]">
                  {t('layoutEditor.unifiedTitle')}
                </h2>
                <p className="truncate text-[12px] text-[var(--polaris-ink-3)]">
                  {targetLabel(activeTarget)}{!isAdminPanel ? ` · ${p('builtIn')}` : ''}
                </p>
              </div>
              <div className="ml-1 flex flex-wrap items-center gap-2">
                <Select
                  aria-label={t('layoutEditor.targetSelect')}
                  size="sm"
                  className="w-44"
                  isDisabled={saving}
                  selectedKeys={[activeTarget]}
                  onSelectionChange={(keys) => {
                    const picked = [...keys][0] as LayoutTargetKey | undefined;
                    if (picked) leave(picked);
                  }}
                >
                  {targets.map((target) => (
                    <SelectItem key={target} textValue={targetLabel(target)}>
                      {targetLabel(target)}
                    </SelectItem>
                  ))}
                </Select>
                {views.length > 1 ? (
                  <Segmented
                    label={t('layoutEditor.viewLabel')}
                    value={activeView}
                    onChange={(next) => {
                      setActiveView(next as LayoutViewKey);
                      setSelectedBlockId(null);
                    }}
                    options={[
                      { value: 'list', label: t('layoutEditor.viewList') },
                      { value: 'detail', label: t('layoutEditor.viewDetail') },
                    ]}
                  />
                ) : null}
              </div>
            </div>
            <Segmented
              className="order-last w-full justify-center sm:order-none sm:w-auto"
              label={t('viewportLabel')}
              value={viewport}
              onChange={setViewport}
              options={[
                { value: 'desktop', label: t('viewport.desktop') },
                { value: 'tablet', label: t('viewport.tablet') },
                { value: 'mobile', label: t('viewport.mobile') },
              ]}
            />
            <div className="flex items-center gap-2">
              <span role="status" className={clsx('hidden items-center gap-1.5 text-[12px] md:inline-flex', dirty ? 'text-warning-700' : 'text-[var(--polaris-ink-3)]')}>
                <span className={clsx('h-1.5 w-1.5 rounded-full', dirty ? 'bg-warning' : success ? 'bg-success' : 'bg-transparent')} />
                {dirty ? t('settingsUnsaved') : success ? t('settingsSaved') : null}
              </span>
              <Button size="sm" variant="light" isDisabled={saving} onPress={() => leave('close')}>{t('closeSettings')}</Button>
              <Button size="sm" color="primary" isLoading={saving} isDisabled={!canSave} onPress={() => void save()}>{t('saveSettings')}</Button>
            </div>
          </header>

          {conflict || error ? (
            <p role="alert" className="bg-danger-50 px-4 py-2 text-small text-danger">{conflict ? t('editConflict') : message(error)}</p>
          ) : null}
          {!source && loadError ? (
            <div role="alert" className="p-4 text-small text-danger">
              {message(loadError)}
              <Button size="sm" variant="light" onPress={() => void (isAdminPanel ? panelLayouts : presentation).mutate()}>{p('retry')}</Button>
            </div>
          ) : null}
          <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
            <aside className="max-h-[48dvh] shrink-0 overflow-y-auto border-b border-[var(--polaris-line)] bg-[var(--polaris-canvas)] lg:max-h-none lg:w-[420px] lg:border-b-0 lg:border-r" style={{ scrollbarGutter: 'stable' }}>
              <fieldset key={activeTarget} disabled={saving || !source || (!available && !dirty)} className="flex flex-col gap-4 px-5 py-4">
                {!optionsValid ? <p role="alert" className="rounded-lg bg-danger-50 px-3 py-2 text-small text-danger">{t('optionInvalid')}</p> : null}

                {!isAdminPanel ? (
                  <p className="text-[12px] leading-5 text-[var(--polaris-ink-3)]">{t('settingsScope')}</p>
                ) : null}
                <CollapsibleEditorSection
                  title={t('layoutEditor.tabLayout')}
                  open={layoutSectionOpen}
                  onOpenChange={setLayoutSectionOpen}
                >
                  <LayoutBlocksPanel
                    target={activeTarget}
                    view={activeView}
                    layout={pageLayout}
                    selectedBlockId={selectedBlockId}
                    onSelectBlock={setSelectedBlockId}
                    onHoverBlock={setHoveredBlockId}
                    onChange={(next) => edit((fields) => ({ ...fields, pageLayout: next }))}
                  />
                </CollapsibleEditorSection>
                {!isAdminPanel ? (
                  <>
                    {appearanceOptions.length > 0 ? (
                      <CollapsibleEditorSection title={t('editorSections.appearance')} defaultOpen>
                        <div className="divide-y divide-[var(--polaris-line-soft)] rounded-xl border border-[var(--polaris-line)] bg-[var(--polaris-card)] shadow-[var(--polaris-shadow-card)]">
                          {appearanceOptions.map((option) => (
                            <OptionRow
                              key={option.key}
                              option={option}
                              value={values[option.key]}
                              onChange={(value) => change(option.key, value)}
                            />
                          ))}
                        </div>
                      </CollapsibleEditorSection>
                    ) : null}

                    {displayOptions.length > 0 ? (
                      <CollapsibleEditorSection
                        title={t('editorSections.display')}
                        defaultOpen={false}
                      >
                        <div className="divide-y divide-[var(--polaris-line-soft)] rounded-xl border border-[var(--polaris-line)] bg-[var(--polaris-card)] shadow-[var(--polaris-shadow-card)]">
                          {displayOptions.map((option) => (
                            <OptionRow
                              key={option.key}
                              option={option}
                              value={values[option.key]}
                              onChange={(value) => change(option.key, value)}
                            />
                          ))}
                        </div>
                      </CollapsibleEditorSection>
                    ) : null}

                    <CollapsibleEditorSection
                      title={t('editorSections.code')}
                      defaultOpen={false}
                      indicator={hasCustomCode}
                    >
                      <div className="flex flex-col gap-4">
                        <p className="flex gap-2 rounded-lg bg-warning-50 px-3 py-2 text-[12px] leading-5 text-warning-800 dark:bg-warning-50/10 dark:text-warning-500">
                          <AlertTriangle size={14} className="mt-0.5 shrink-0" />
                          {t('customCodeWarning')}
                        </p>
                        <CodeField label={t('headCodeLabel')} help={t('headCodeHelp')} value={headCode} limit={HEAD_CODE_MAX_BYTES} bytes={t('bytes')} placeholder="<style>…</style>" onChange={(next) => edit((fields) => ({ ...fields, headCode: next }))} />
                        <CodeField label={t('contentHtmlLabel')} help={t('contentHtmlHelp')} value={contentHtml} limit={CONTENT_HTML_MAX_BYTES} bytes={t('bytes')} placeholder="<p>…</p>" onChange={(next) => edit((fields) => ({ ...fields, contentHtml: next }))} />
                      </div>
                    </CollapsibleEditorSection>
                  </>
                ) : null}
              </fieldset>
            </aside>

            <section aria-label={t('livePreview')} className="flex min-h-[320px] min-w-0 flex-1 flex-col bg-[var(--polaris-well)]">
              <div className="flex items-center justify-between gap-3 px-5 pt-3 text-[12px] text-[var(--polaris-ink-3)]">
                <span>{t('livePreviewHint')}</span>
                <Button as="a" size="sm" variant="light" href={previewUrl} target="_blank" rel="noopener noreferrer" startContent={<ExternalLink size={13} />} className="h-7 min-w-0 px-2 text-[12px]">
                  {t('openInNewTab')}
                </Button>
              </div>
              <div className="flex min-h-0 flex-1 justify-center overflow-auto p-4 sm:p-5">
                <div
                  className={clsx('flex h-full min-h-[280px] overflow-hidden border border-[var(--polaris-line)] bg-white shadow-[0_1px_3px_rgb(0_0_0/0.06),0_8px_24px_-12px_rgb(0_0_0/0.12)] transition-[width] duration-300 ease-out', viewport === 'desktop' ? 'w-full rounded-xl' : 'rounded-[22px]')}
                  style={width ? { width, maxWidth: '100%' } : undefined}
                >
                  <BuiltinPreview
                    target={activeTarget}
                    previewUrl={previewUrl}
                    page={{ theme: null, themeOptions: values }}
                    values={draft.values}
                    headCode={draft.headCode}
                    contentHtml={draft.contentHtml}
                    pageLayout={draft.pageLayout}
                    selectedBlockId={selectedBlockId}
                    hoveredBlockId={hoveredBlockId}
                    onSelectBlock={handleSelectBlockFromPreview}
                  />
                </div>
              </div>
            </section>
          </div>
        </div>
      </ModalContent>
    </Modal>
    {pending || blocked ? (
      <Modal isOpen onClose={cancel} isDismissable={!saving} hideCloseButton isKeyboardDismissDisabled={saving}>
        <ModalContent>
          <ModalHeader>{t('settingsUnsaved')}</ModalHeader>
          <ModalBody>
            <p>{t('leaveDraft', { page: targetLabel(activeTarget) })}</p>
            {conflict ? <p role="alert" className="text-small text-danger">{t('editConflict')}</p> : null}
          </ModalBody>
          <ModalFooter className="flex-wrap">
            <Button size="sm" variant="bordered" isDisabled={saving} onPress={cancel}>{t('cancel')}</Button>
            <Button size="sm" color="danger" variant="flat" isDisabled={saving} onPress={() => proceed(pending)}>{t('discardSettings')}</Button>
            <Button size="sm" color="primary" isDisabled={!canSave} isLoading={saving} onPress={() => void save(true)}>
              {switching ? t('saveAndSwitch') : t('saveAndLeave')}
            </Button>
          </ModalFooter>
        </ModalContent>
      </Modal>
    ) : null}
    </>
  );
}

function CollapsibleEditorSection({
  title,
  defaultOpen = true,
  open: controlledOpen,
  onOpenChange,
  indicator = false,
  children,
}: {
  title: string;
  defaultOpen?: boolean;
  open?: boolean;
  onOpenChange?: (next: boolean) => void;
  indicator?: boolean;
  children: ReactNode;
}) {
  const [internalOpen, setInternalOpen] = useState(defaultOpen);
  const open = controlledOpen ?? internalOpen;
  const toggle = () => {
    const next = !open;
    if (onOpenChange) onOpenChange(next);
    else setInternalOpen(next);
  };
  return (
    <section className="flex flex-col gap-2.5 border-b border-[var(--polaris-line-soft)] pb-4 last:border-b-0 last:pb-0">
      <button
        type="button"
        aria-expanded={open}
        onClick={toggle}
        className="flex w-full items-center justify-between gap-2 rounded-lg py-0.5 text-left transition-colors hover:text-[var(--polaris-ink)]"
      >
        <span className="inline-flex items-center gap-2 text-[12.5px] font-semibold tracking-wide text-[var(--polaris-ink-2)]">
          <span>{title}</span>
          {indicator ? <span className="h-1.5 w-1.5 rounded-full bg-primary" /> : null}
        </span>
        <ChevronDown
          size={14}
          className={clsx(
            'shrink-0 text-[var(--polaris-ink-4)] transition-transform duration-200',
            open ? 'rotate-0' : '-rotate-90',
          )}
        />
      </button>
      {open ? <div>{children}</div> : null}
    </section>
  );
}

function ResetButton({ visible, onPress }: { visible: boolean; onPress: () => void }) {
  const settings = useTranslations('admin.settings');
  if (!visible) return null;
  return (
    <Tooltip content={settings('resetToDefault')} delay={300} closeDelay={0}>
      <Button isIconOnly size="sm" variant="light" aria-label={settings('resetToDefault')} onPress={onPress} className="h-6 w-6 min-w-6 text-[var(--polaris-ink-3)]">
        <RotateCcw size={13} />
      </Button>
    </Tooltip>
  );
}

function OptionRow({ option, value, onChange }: { option: ThemeOption; value: unknown; onChange: (value: unknown) => void }) {
  const current = value ?? option.default;
  const customized = value !== undefined && value !== null;
  const label = (
    <span className="min-w-0">
      <span className="block text-[13px] font-medium text-[var(--polaris-ink)]">{option.label}</span>
      {option.description ? <span className="mt-0.5 block text-[12px] leading-5 text-[var(--polaris-ink-3)]">{option.description}</span> : null}
    </span>
  );
  const reset = <ResetButton visible={customized} onPress={() => onChange(undefined)} />;

  if (option.type === 'boolean')
    return (
      <div className="flex items-center gap-3 px-3.5 py-2.5">
        <div className="min-w-0 flex-1">{label}</div>
        {reset}
        <Switch size="sm" aria-label={option.label} isSelected={current === true} onValueChange={(next) => onChange(next)} />
      </div>
    );

  if (option.type === 'color')
    return (
      <div className="flex items-center gap-3 px-3.5 py-2.5">
        <div className="min-w-0 flex-1">{label}</div>
        {reset}
        <ThemeColorOption compact option={option} value={value} onChange={onChange} />
      </div>
    );

  if (option.type === 'select')
    return (
      <div className="flex items-center gap-3 px-3.5 py-2.5">
        <div className="min-w-0 flex-1">{label}</div>
        {reset}
        <Segmented
          label={option.label}
          value={String(current ?? '')}
          onChange={(next) => onChange(next)}
          options={(option.choices ?? []).map((choice) => ({ value: choice, label: option.choiceLabels?.[choice] ?? choice }))}
        />
      </div>
    );

  if (option.type === 'number' && option.min !== undefined && option.max !== undefined) {
    const step = option.step ?? 1;
    const number = typeof current === 'number' ? current : option.min;
    if (step === 1 && option.max - option.min <= 5)
      return (
        <div className="flex items-center gap-3 px-3.5 py-2.5">
          <div className="min-w-0 flex-1">{label}</div>
          {reset}
          <Segmented
            label={option.label}
            value={String(number)}
            onChange={(next) => onChange(Number(next))}
            options={Array.from({ length: option.max - option.min + 1 }, (_, index) => String(option.min! + index)).map((choice) => ({ value: choice, label: choice }))}
          />
        </div>
      );
    return (
      <div className="flex flex-col gap-2 px-3.5 py-3">
        <div className="flex items-center gap-3">
          <div className="min-w-0 flex-1">{label}</div>
          {reset}
          <NumberField option={option} value={value} onChange={onChange} />
        </div>
        <Slider
          aria-label={option.label}
          size="sm"
          minValue={option.min}
          maxValue={option.max}
          step={step}
          value={Math.min(option.max, Math.max(option.min, number))}
          onChange={(next) => onChange(Array.isArray(next) ? next[0] : next)}
          classNames={{ track: 'cursor-pointer' }}
        />
      </div>
    );
  }

  if (option.type === 'number')
    return (
      <div className="flex items-center gap-3 px-3.5 py-2.5">
        <div className="min-w-0 flex-1">{label}</div>
        {reset}
        <NumberField option={option} value={value} onChange={onChange} />
      </div>
    );

  return (
    <div className="flex flex-col gap-2 px-3.5 py-3">
      <div className="flex items-center gap-3">
        <div className="min-w-0 flex-1">{label}</div>
        {reset}
      </div>
      <Input aria-label={option.label} size="sm" type="text" maxLength={option.key === 'title' ? 200 : 1000} value={String(current ?? '')} onValueChange={(next) => onChange(next)} />
    </div>
  );
}

function NumberField({ option, value, onChange }: { option: ThemeOption; value: unknown; onChange: (value: number | undefined) => void }) {
  const [draft, setDraft] = useState(String(value ?? option.default ?? ''));
  useEffect(() => setDraft(String(value ?? option.default ?? '')), [value, option.default]);
  return (
    <Input
      aria-label={option.label}
      type="number"
      size="sm"
      min={option.min}
      max={option.max}
      step={option.step}
      value={draft}
      classNames={{ base: 'w-[5.5rem]', input: 'text-right tabular-nums' }}
      onValueChange={(next) => {
        setDraft(next);
        onChange(next === '' ? undefined : Number(next));
      }}
    />
  );
}

function CodeField({ label, help, value, limit, bytes, placeholder, onChange }: {
  label: string; help: string; value: string; limit: number; bytes: string; placeholder: string; onChange: (value: string) => void;
}) {
  const size = utf8Length(value);
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-baseline justify-between gap-3">
        <span className="text-[13px] font-medium text-[var(--polaris-ink)]">{label}</span>
        <span className={clsx('text-[11px] tabular-nums', size > limit ? 'text-danger' : 'text-[var(--polaris-ink-4)]')}>{size} / {limit} {bytes}</span>
      </div>
      <Textarea
        aria-label={label}
        value={value}
        minRows={4}
        maxRows={14}
        placeholder={placeholder}
        spellCheck="false"
        isInvalid={size > limit}
        onValueChange={onChange}
        classNames={{ input: 'font-mono text-[12px] leading-5' }}
      />
      <span className="text-[12px] leading-5 text-[var(--polaris-ink-3)]">{help}</span>
    </div>
  );
}

// 内置公开页与后台面板共用同一套同源 postMessage 预览协议，120ms 防抖推送草稿，支持双向高亮联动。
// Unified same-origin preview frame for both public pages and admin panels with bidirectional block selection.
function BuiltinPreview({
  target,
  previewUrl,
  page,
  values,
  headCode,
  contentHtml,
  pageLayout,
  selectedBlockId,
  hoveredBlockId,
  onSelectBlock,
}: {
  target: LayoutTargetKey;
  previewUrl: string;
  page: PageSettings;
  values: Record<string, unknown>;
  headCode: string;
  contentHtml: string;
  pageLayout: PageLayoutConfig;
  selectedBlockId: string | null;
  hoveredBlockId: string | null;
  onSelectBlock: (blockId: string) => void;
}) {
  const t = useTranslations('admin.themes');
  const frame = useRef<HTMLIFrameElement>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    setReady(false);
  }, [previewUrl]);

  const draftMessage = useMemo<PreviewDraft>(() => {
    if (isAdminPanelTarget(target)) {
      return {
        kind: target,
        pageLayout,
        selectedBlockId,
        hoveredBlockId,
      };
    }
    const kind = target as PageKind;
    let view;
    try { view = resolveBuiltinPageView(kind, { ...page, themeOptions: values }); }
    catch { view = resolveBuiltinPageView(kind, { ...page, themeOptions: {} }); }
    return {
      kind,
      view: {
        accent: view.accent, radius: view.radius, width: view.width, density: view.density, layout: view.layout, columns: view.columns,
        showHistory: view.showHistory, showLatency: view.showLatency, showAvailability: view.showAvailability, showExpiry: view.showExpiry, showCountry: view.showCountry,
      },
      headCode,
      contentHtml,
      pageLayout,
      selectedBlockId,
      hoveredBlockId,
    };
  }, [target, page, values, headCode, contentHtml, pageLayout, selectedBlockId, hoveredBlockId]);

  const latest = useRef(draftMessage);
  latest.current = draftMessage;

  const postDraft = useCallback(() => {
    frame.current?.contentWindow?.postMessage(
      { type: PREVIEW_DRAFT_MESSAGE, ...latest.current },
      window.location.origin,
    );
  }, []);

  useEffect(() => {
    function handle(event: MessageEvent) {
      if (event.source !== frame.current?.contentWindow || event.origin !== window.location.origin) return;
      if (event.data?.type === PREVIEW_READY_MESSAGE) {
        postDraft();
        setReady(true);
        return;
      }
      if (event.data?.type === PREVIEW_SELECT_BLOCK_MESSAGE && typeof event.data.blockId === 'string') {
        onSelectBlock(event.data.blockId);
      }
    }
    window.addEventListener('message', handle);
    return () => window.removeEventListener('message', handle);
  }, [postDraft, onSelectBlock]);

  useEffect(() => {
    if (!ready) return;
    const timer = window.setTimeout(postDraft, 120);
    return () => window.clearTimeout(timer);
  }, [draftMessage, ready, postDraft]);

  // Immediate hover/selection sync without 120ms debounce for responsive canvas highlight.
  useEffect(() => {
    if (!ready) return;
    frame.current?.contentWindow?.postMessage(
      { type: PREVIEW_HOVER_BLOCK_MESSAGE, selectedBlockId, hoveredBlockId },
      window.location.origin,
    );
  }, [ready, selectedBlockId, hoveredBlockId]);

  return (
    <div className="relative flex min-h-0 w-full flex-1">
      {!ready ? <div className="absolute inset-0 flex items-center justify-center text-small text-default-500">{t('previewLoading')}</div> : null}
      <iframe
        key={previewUrl}
        ref={frame}
        title={t('livePreview')}
        src={previewUrl}
        onLoad={() => {
          postDraft();
          setReady(true);
        }}
        className={clsx('h-full w-full border-0 bg-white transition-opacity duration-200', ready ? 'opacity-100' : 'opacity-0')}
      />
    </div>
  );
}
