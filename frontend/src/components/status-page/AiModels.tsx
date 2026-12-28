import { AiFailureAge } from '@/components/ai/AiFailure';
import { AiCheckBadges } from '@/components/ai/AiBadges';
import { AiRail, recentLatency } from '@/components/ai/AiRail';
import { effectiveCheckType, effectiveStream, formatTpsValue, formatTtftMs } from '@/components/ai/performance';
import { aiLiveLabelKey, aiLiveTone, aiStatusKey } from '@/components/ai/status';
import { usePresentationView } from '@/components/context/PresentationViewContext';
import { GlyphTile } from '@/components/ui/GlyphTile';
import { SparkLine } from '@/components/ui/MetricFigures';
import { TONE_TEXT } from '@/components/ui/StatusDot';
import { MotionDisclosure } from '@/components/ui/MotionDisclosure';
import { useTimeAgo } from '@/hooks/useTimeAgo';
import type { MonitorFilterStatus } from '@/types/monitor';
import type { Tone } from '@/types/tone';
import clsx from 'clsx';
import { Bot, ChevronDown, ChevronRight } from 'lucide-react';
import { memo, useEffect, useId, useMemo, useState } from 'react';
import { Link, useLocation } from 'react-router';
import { useFormatter, useTranslations } from 'use-intl';
import type { PublicAiModel } from '../../../../shared/ai-management';

export function filterAiModels(models: PublicAiModel[], search: string, filter: MonitorFilterStatus, unavailable = false, searchChannels = true) {
  const term = search.trim().toLowerCase();
  return models.filter((model) => (!term || model.name.toLowerCase().includes(term) || searchChannels && model.channel.name.toLowerCase().includes(term)) && (filter === 'all' || (unavailable ? 'unknown' : aiStatusKey(model.live)) === filter));
}

const MIX: Array<{ tone: Tone; fill: string }> = [
  { tone: 'down', fill: 'bg-danger' },
  { tone: 'warn', fill: 'bg-warning' },
  { tone: 'pending', fill: 'bg-orange-500' },
  { tone: 'up', fill: 'bg-[var(--polaris-rail-up)]' },
  { tone: 'idle', fill: 'bg-default-300' },
];

function availabilityInk(value: number | null) {
  if (value === null) return 'text-[var(--polaris-ink-3)]';
  if (value >= 99) return 'text-[var(--polaris-ink)]';
  if (value >= 95) return 'text-warning-700';
  return 'text-danger-600';
}

export function AiModels({ models, error, loading, retry, view, filterKey = null }: { models: PublicAiModel[]; error: boolean; loading: boolean; retry: () => void; view?: 'grid' | 'list'; filterKey?: string | null }) {
  const t = useTranslations('ai');
  const presentation = usePresentationView();
  const cards = view ? view === 'grid' : presentation?.layout === 'cards';
  const columns = ['lg:grid-cols-1', 'lg:grid-cols-2', 'lg:grid-cols-3', 'lg:grid-cols-4'][Math.max(0, Math.min(3, (presentation?.columns ?? 3) - 1))];
  const { up, mix, channels } = useMemo(() => {
    const channels = new Map<string, { channel: PublicAiModel['channel']; models: PublicAiModel[] }>();
    for (const model of models) {
      const group = channels.get(model.channel.id);
      if (group) group.models.push(model);
      else channels.set(model.channel.id, { channel: model.channel, models: [model] });
    }
    return { channels, ...summarize(models, error) };
  }, [models, error]);
  if (!models.length && !error && !loading) return null;

  return (
    <section className="mt-6 sm:mt-8" aria-labelledby="ai-models-title">
      <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-1">
        <h2 id="ai-models-title" className="flex items-center gap-2 text-[16px] leading-6 font-semibold tracking-[-0.01em] text-[var(--polaris-ink)]">
          <Bot size={16} className="text-[var(--polaris-ink-3)]" aria-hidden="true" />
          {t('title')}
        </h2>
        {models.length ? (
          <span className="polaris-num ml-auto flex items-center gap-3 text-[12.5px] text-[var(--polaris-ink-3)]">
            <span aria-hidden="true" className="hidden h-1.5 w-16 gap-px overflow-hidden rounded-full bg-[var(--polaris-rail-empty)] sm:flex">
              {mix.map((row) => (
                <span key={row.tone} className={clsx('h-full', row.fill)} style={{ width: `${(row.n / models.length) * 100}%` }} />
              ))}
            </span>
            {t('upCount', { up, total: models.length })}
          </span>
        ) : null}
      </div>

      {error ? (
        <div role="alert" className="mb-4 flex flex-wrap items-center gap-2 text-[13px] text-[var(--polaris-ink-3)]">
          <p>{t(models.length ? 'staleData' : 'loadFailed')}</p>
          <button type="button" className="underline underline-offset-4 hover:text-[var(--polaris-ink)]" onClick={retry}>
            {t('retry')}
          </button>
        </div>
      ) : null}
      {loading && !models.length ? <span role="status" aria-label={t('loading')} className="polaris-shimmer block h-[68px] rounded-xl" /> : null}

      <div className="flex flex-col gap-3 sm:gap-5">
        {[...channels.values()].map(({ channel, models: own }) => (
          <ChannelGroup key={channel.id} channel={channel} models={own} error={error}
            filterKey={filterKey} cards={cards} columns={columns} />
        ))}
      </div>
    </section>
  );
}

// Channels start folded; only ones the visitor opened are remembered. / 渠道默认折叠，只记住访客展开过的。
const CHANNEL_FOLDS_KEY = 'uptime-polaris.ai.expanded-channels';

function expandedChannels(): string[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(CHANNEL_FOLDS_KEY) ?? '[]');
    return Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : [];
  } catch { return []; }
}

function summarize(models: PublicAiModel[], error: boolean) {
  const counts = new Map<Tone, number>();
  for (const model of models) {
    const tone = aiLiveTone(model.live, error);
    counts.set(tone, (counts.get(tone) ?? 0) + 1);
  }
  const mix = MIX.map(row => ({ ...row, n: counts.get(row.tone) ?? 0 })).filter(row => row.n);
  const up = counts.get('up') ?? 0;
  const dot = up === models.length ? 'bg-success' : counts.get('down') === models.length ? 'bg-danger'
    : error || counts.get('idle') === models.length ? 'bg-default-300' : 'bg-warning';
  return { up, mix, dot };
}

type GroupItems = { models: PublicAiModel[]; error: boolean; cards: boolean; columns: string };

function ChannelGroup({ channel, models, error, filterKey, cards, columns }: GroupItems & {
  channel: PublicAiModel['channel']; filterKey: string | null;
}) {
  const t = useTranslations('ai');
  const id = useId();
  const [folded, setFolded] = useState(() => !expandedChannels().includes(channel.id));
  // A search owns a temporary override, never the visitor's saved preference.
  const [closedFor, setClosedFor] = useState<string | null>(null);
  useEffect(() => { setClosedFor(null); }, [filterKey]);
  const open = filterKey === null ? !folded : closedFor !== filterKey;
  const { up, mix, dot } = useMemo(() => summarize(models, error), [models, error]);
  const toggle = () => {
    if (filterKey !== null) {
      setClosedFor(open ? filterKey : null);
      return;
    }
    const next = !folded;
    setFolded(next);
    try {
      const ids = new Set(expandedChannels());
      if (next) ids.delete(channel.id); else ids.add(channel.id);
      localStorage.setItem(CHANNEL_FOLDS_KEY, JSON.stringify([...ids]));
    } catch {}
  };
  return (
    <section aria-labelledby={id}>
      <h3 id={id} className="text-[15px] leading-6 font-semibold text-[var(--polaris-ink)]">
        <button type="button" aria-expanded={open} aria-controls={`${id}-models`} onClick={toggle}
          className="flex min-h-11 w-full min-w-0 items-center gap-1.5 rounded-md text-left transition-colors hover:bg-[var(--polaris-hover)]">
          <ChevronDown size={16} aria-hidden="true" className={clsx('shrink-0 text-[var(--polaris-ink-3)] transition-transform duration-200', !open && '-rotate-90')} />
          <span className="truncate" title={channel.name}>{channel.name}</span>
          <span className="polaris-num ml-auto flex shrink-0 items-center gap-2 text-[12.5px] font-normal text-[var(--polaris-ink-3)]">
            <span aria-hidden="true" className="hidden h-1.5 w-16 gap-px overflow-hidden rounded-full bg-[var(--polaris-rail-empty)] sm:flex">
              {mix.map(row => <span key={row.tone} className={clsx('h-full', row.fill)} style={{ width: `${row.n / models.length * 100}%` }} />)}
            </span>
            <span aria-hidden="true" className={clsx('h-1.5 w-1.5 rounded-full transition-colors', dot)} />
            {t('upCount', { up, total: models.length })}
          </span>
        </button>
      </h3>
      <div id={`${id}-models`}>
        <MotionDisclosure open={open}>
          <ChannelItems models={models} error={error} cards={cards} columns={columns} />
        </MotionDisclosure>
      </div>
    </section>
  );
}

// Disclosure mounts this subtree only while open, retaining the exit transition.
function ChannelItems({ models, cards, columns, error }: GroupItems) {
  const Item = cards ? ModelTile : ModelRow;
  return (
    <ul className={cards ? clsx('grid grid-cols-1 gap-4 sm:grid-cols-2', columns)
      : 'polaris-card divide-y divide-[var(--polaris-line-soft)] overflow-hidden'}>
      {models.map(model => <Item key={model.id} model={model} error={error} />)}
    </ul>
  );
}

interface ItemProps {
  model: PublicAiModel;
  error: boolean;
}

function MetaLine({ model, error }: { model: PublicAiModel; error: boolean }) {
  const t = useTranslations('ai');
  const presentation = usePresentationView();
  const ago = useTimeAgo();
  const { live } = model;
  const tone = aiLiveTone(live, error);
  const ttft = formatTtftMs(live.ttftMs);
  const tps = formatTpsValue(live.tps);
  const parts: React.ReactNode[] = [];
  if (presentation?.showLatency !== false && live.checkedAt && tone === 'up') {
    if (live.latencyMs !== null) parts.push(<span className="polaris-num">{Math.round(live.latencyMs)} ms</span>);
    if (ttft) parts.push(<span className="polaris-num">{t('metricTtft', { value: ttft })}</span>);
    if (tps) parts.push(<span className="polaris-num">{t('metricTps', { value: tps })}</span>);
  }
  if (tone === 'down') parts.push(<AiFailureAge model={model} />);
  else if (live.checkedAt) parts.push(<span className="text-[var(--polaris-ink-3)]">{ago(live.checkedAt)}</span>);
  return (
    <div className={clsx('mt-0.5 flex min-w-0 items-center gap-x-1.5 gap-y-0.5 text-[12px] text-[var(--polaris-ink-3)]', tone === 'down' ? 'overflow-hidden' : 'flex-wrap')}>
      <span className={clsx('font-medium', tone === 'down' && 'truncate', tone === 'idle' ? 'text-[var(--polaris-ink-3)]' : TONE_TEXT[tone])}>{t(aiLiveLabelKey(live, error))}</span>
      {parts.map((part, index) => (
        <span key={index} className="flex shrink-0 items-center gap-1.5">
          <span aria-hidden="true" className="text-[var(--polaris-ink-3)]">
            ·
          </span>
          {part}
        </span>
      ))}
    </div>
  );
}

function Availability({ model, large = false }: { model: PublicAiModel; large?: boolean }) {
  const t = useTranslations('ai');
  const format = useFormatter();
  const presentation = usePresentationView();
  if (presentation?.showAvailability === false) return null;
  const value = model.live.availabilityPct;
  return (
    <div className="shrink-0 text-right">
      <span className={clsx('polaris-num block font-semibold', large ? 'text-[15px] leading-5' : 'text-[13.5px]', availabilityInk(value))}>
        {value === null ? '—' : `${format.number(value, { maximumFractionDigits: 2 })}%`}
      </span>
      <span className="block text-[11px] text-[var(--polaris-ink-3)]">{t('availabilityShort')}</span>
    </div>
  );
}

const ModelRow = memo(function ModelRow({ model, error }: ItemProps) {
  const t = useTranslations('ai');
  const presentation = usePresentationView();
  const location = useLocation();
  const history = presentation?.showHistory !== false;
  const detailHref = `/ai/${encodeURIComponent(model.id)}${location.search}`;
  const from = `${location.pathname}${location.search}`;

  return (
    <li style={{ contentVisibility: 'auto', containIntrinsicSize: 'auto 138px' }}>
      <Link
        to={detailHref}
        state={{ from }}
        aria-label={`${model.name} · ${t('viewDetails')}`}
        className={clsx(
          'group grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-2.5 px-4 transition-colors hover:bg-[var(--polaris-hover)] sm:px-5 md:grid-cols-[minmax(0,1fr)_minmax(0,300px)_4.75rem_auto] md:gap-6',
          presentation?.density === 'compact' ? 'py-2' : presentation?.density === 'comfortable' ? 'py-5' : 'py-3.5',
        )}
      >
        <div className="col-span-2 flex min-w-0 items-center gap-3 md:col-span-1">
          <GlyphTile badge={aiLiveTone(model.live, error)}>
            <Bot size={17} />
          </GlyphTile>
          <div className="min-w-0 flex-1">
            <div className="flex min-w-0 items-center gap-1.5">
              <h3 className="min-w-0 truncate text-[14px] font-medium text-[var(--polaris-ink)] transition-colors group-hover:text-primary">{model.name}</h3>
              <AiCheckBadges checkType={effectiveCheckType(model)} stream={effectiveStream(model)} />
            </div>
            <MetaLine model={model} error={error} />
          </div>
        </div>
        {history ? <AiRail checks={model.recent} max={40} className="min-w-0" /> : <span className="hidden md:block" />}
        <Availability model={model} />
        <span className="col-span-2 inline-flex items-center gap-1 justify-self-start text-[12px] text-[var(--polaris-ink-3)] transition-colors group-hover:text-[var(--polaris-ink)] md:col-span-1 md:justify-self-end">
          <span className="md:sr-only">{t('viewDetails')}</span>
          <ChevronRight size={15} aria-hidden="true" className="transition-transform group-hover:translate-x-0.5" />
        </span>
      </Link>
    </li>
  );
});

const ModelTile = memo(function ModelTile({ model, error }: ItemProps) {
  const t = useTranslations('ai');
  const presentation = usePresentationView();
  const location = useLocation();
  const history = presentation?.showHistory !== false;
  const series = recentLatency(model.recent, 60);
  const hasLine = series.filter((value) => value !== null).length > 1;
  const detailHref = `/ai/${encodeURIComponent(model.id)}${location.search}`;
  const from = `${location.pathname}${location.search}`;

  return (
    <li style={{ contentVisibility: 'auto', containIntrinsicSize: 'auto 200px' }} className="polaris-card min-w-0 overflow-hidden transition-colors hover:border-[var(--polaris-line-strong)]">
      <Link
        to={detailHref}
        state={{ from }}
        aria-label={`${model.name} · ${t('viewDetails')}`}
        className={clsx('group flex h-full flex-col gap-4', presentation?.density === 'compact' ? 'p-3' : presentation?.density === 'comfortable' ? 'p-6' : 'p-4')}
      >
        <div className="flex items-start gap-3">
          <GlyphTile badge={aiLiveTone(model.live, error)}>
            <Bot size={17} />
          </GlyphTile>
          <div className="min-w-0 flex-1">
            <div className="flex min-w-0 items-center gap-1.5">
              <h3 className="min-w-0 truncate text-[14px] font-medium text-[var(--polaris-ink)] transition-colors group-hover:text-primary">{model.name}</h3>
              <AiCheckBadges checkType={effectiveCheckType(model)} stream={effectiveStream(model)} />
            </div>
            <MetaLine model={model} error={error} />
          </div>
          <Availability model={model} large />
        </div>
        {presentation?.showLatency === false ? null : hasLine ? (
          <SparkLine values={series} height={44} className="text-[var(--polaris-chart)]" />
        ) : (
          <div className="h-11 rounded-lg bg-[var(--polaris-well)]" aria-hidden="true" />
        )}
        {history ? <AiRail checks={model.recent} max={30} height="h-5" /> : null}
        <span className="mt-auto inline-flex items-center gap-1 text-[12px] font-medium text-[var(--polaris-ink-3)] transition-colors group-hover:text-[var(--polaris-ink)]">
          {t('viewDetails')}
          <ChevronRight size={14} aria-hidden="true" className="transition-transform group-hover:translate-x-0.5" />
        </span>
      </Link>
    </li>
  );
});
