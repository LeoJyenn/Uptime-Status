import { AnimatedNumber } from '@/components/ui/MetricFigures';
import type { MonitorStatusCounts, SystemStatus } from '@/lib/monitor-status';
import clsx from 'clsx';
import { AnimatePresence, motion } from 'framer-motion';
import { Check, Loader2, TriangleAlert, X } from 'lucide-react';
import { useFormatter, useTranslations } from 'use-intl';
import { uptimeInk } from './status';
import { RefreshControl, useCountdown } from './RefreshControl';
import type { RefreshTimer } from './useRefreshTimer';

const ORB: Record<SystemStatus | 'loading', { tone: string; icon: typeof Check; ring: string }> = {
  normal: { tone: 'text-success', icon: Check, ring: 'bg-success/10' },
  warning: { tone: 'text-warning', icon: TriangleAlert, ring: 'bg-warning/12' },
  error: { tone: 'text-danger', icon: X, ring: 'bg-danger/10' },
  unknown: { tone: 'text-default-400', icon: TriangleAlert, ring: 'bg-default-100' },
  loading: { tone: 'text-default-400', icon: Loader2, ring: 'bg-default-100' },
};

const HEADLINE: Record<SystemStatus, string> = {
  normal: 'status.systemNormal',
  warning: 'status.systemWarning',
  error: 'status.systemError',
  unknown: 'status.systemUnknown',
};

/**
 * The top of the page: one sentence about the whole system, the counts behind
 * it, the day's availability, and the refresh clock.
 *
 * The orb is the only large colour on the page, and it is the colour of the
 * worst thing on it - the reader knows the answer before reading a word. When
 * the answer changes while the page is open, the orb settles into its new
 * colour and the sentence slides over, so the change is seen, not just shown.
 *
 * 页面顶部以一句话概括系统，并显示相关统计数量、当日可用率和刷新时间。
 * 状态球是页面唯一的大面积颜色，使用最严重状态的颜色，让访客读文字之前就能了解情况。
 * 页面打开期间状态变化时，状态球过渡到新颜色、文字滑动，直观提示变化。
 */
export function StatusHero({
  counts,
  status,
  loading,
  timer,
  uptime24h,
  aiOnly = false,
}: {
  counts: MonitorStatusCounts;
  status: SystemStatus;
  loading: boolean;
  timer: RefreshTimer;
  uptime24h: number | null;
  aiOnly?: boolean;
}) {
  const t = useTranslations();
  const parts: StatusPart[] = [];
  if (!loading) {
    if (counts.down) parts.push({ key: 'down', dot: 'bg-danger', label: t(aiOnly ? 'ai.down' : 'node.offline'), n: counts.down });
    if (counts.warn) parts.push({ key: 'warn', dot: 'bg-warning', label: t('common.status.warn'), n: counts.warn });
    if (counts.pending) parts.push({ key: 'pending', dot: 'bg-warning', label: t('node.pending'), n: counts.pending });
    if (counts.unknown) parts.push({ key: 'unknown', dot: 'bg-default-300', label: t('common.status.unknown'), n: counts.unknown });
    parts.push({ key: 'up', dot: 'bg-success', label: t(aiOnly ? 'ai.up' : 'node.online'), n: counts.up });
  }

  return (
    <StatusHeroLayout
      status={status} loading={loading} timer={timer} uptime24h={uptime24h} parts={parts}
      headline={aiOnly ? t(`ai.system.${status}`) : t(HEADLINE[status])}
      totalLabel={t(aiOnly ? 'ai.modelCount' : 'common.island.monitors', { n: counts.total })}
    />
  );
}

export type StatusPart = { key: string; dot: string; label: string; n: number };

export function StatusHeroLayout({
  status, loading, headline, totalLabel, parts, timer, uptime24h = null, actions,
}: {
  status: SystemStatus;
  loading: boolean;
  headline: string;
  totalLabel: string;
  parts: StatusPart[];
  timer: RefreshTimer;
  uptime24h?: number | null;
  actions?: React.ReactNode;
}) {
  const t = useTranslations();
  const format = useFormatter();
  const state = loading ? 'loading' : status;
  const orb = ORB[state];
  const Icon = orb.icon;

  return (
    <section className="pt-6 pb-5 sm:pt-12 sm:pb-7">
      <div className="flex flex-col gap-4 sm:gap-6 sm:flex-row sm:items-center">
        <div className="flex min-w-0 items-center gap-4 sm:gap-5">
          <span
            key={state}
            className={clsx('polaris-pop relative flex h-14 w-14 shrink-0 items-center justify-center rounded-full transition-colors duration-500', orb.ring, orb.tone)}
          >
            {!loading && status !== 'unknown' ? (
              <span aria-hidden="true" className="polaris-ripple absolute inset-2 rounded-full opacity-60" />
            ) : null}
            <span className="relative flex h-8 w-8 items-center justify-center rounded-full bg-current shadow-[0_6px_16px_-6px_currentColor]">
              <Icon size={17} strokeWidth={2.5} className={clsx('text-white', loading && 'animate-spin')} />
            </span>
          </span>
          <div className="min-w-0">
            {/* The page's one <h1>: the answer the visitor came for. / 页面唯一的 <h1>：展示访客关注的总体状态。 */}
            <div className="relative overflow-hidden" aria-live="polite" aria-atomic="true">
              <AnimatePresence mode="popLayout" initial={false}>
                <motion.h1
                  key={state}
                  initial={{ y: '60%', opacity: 0 }}
                  animate={{ y: 0, opacity: 1 }}
                  exit={{ y: '-60%', opacity: 0 }}
                  transition={{ duration: 0.32, ease: [0.22, 1, 0.36, 1] }}
                  className="text-[24px] leading-tight font-semibold tracking-[-0.025em] text-[var(--polaris-ink)] sm:text-[30px]"
                >
                  {loading ? t('status.loading') : headline}
                </motion.h1>
              </AnimatePresence>
            </div>
            <p className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-[var(--polaris-ink-3)]">
              {loading ? (
                <span className="polaris-shimmer h-4 w-48 rounded" />
              ) : (
                <>
                  <span className="polaris-num">{totalLabel}</span>
                  {parts.map((part) => (
                    <span key={part.key} className="polaris-num flex items-center gap-1.5">
                      <span className={clsx('h-1.5 w-1.5 rounded-full', part.dot, part.key === 'down' && 'polaris-halo')} />
                      {part.label} <AnimatedNumber value={part.n} />
                    </span>
                  ))}
                  {uptime24h !== null ? (
                    <span className="polaris-num flex items-center gap-1.5">
                      <span className="text-[var(--polaris-ink-4)]">·</span>
                      {t('common.col.uptime')}
                      <span className={clsx('font-medium', uptimeInk(uptime24h))}>
                        <AnimatedNumber value={Math.min(100, uptime24h * 100)} decimals={2} suffix="%" />
                      </span>
                      <span className="text-[11px] text-[var(--polaris-ink-4)]">24h</span>
                    </span>
                  ) : null}
                </>
              )}
            </p>
          </div>
        </div>

        <div className="flex flex-col gap-1.5 sm:ml-auto sm:items-end">
          <div className="flex flex-wrap items-center gap-2">
            <RefreshControl timer={timer} />
            {actions ? <div className="hidden sm:block">{actions}</div> : null}
          </div>
          {/* Re-keyed on every refresh, so the time settles in when it changes. / 每次刷新时更新键，让时间变化时播放入场动效。 */}
          {timer.lastRefresh !== null ? <span key={timer.lastRefresh} className="polaris-rise polaris-num flex items-center gap-1.5 text-[11.5px] text-[var(--polaris-ink-3)]">
            <span className={clsx('h-1.5 w-1.5 rounded-full', timer.paused ? 'bg-default-300' : 'polaris-live bg-success')} />
            {t('timer.lastTime', {
              time: format.dateTime(new Date(timer.lastRefresh), { hour: 'numeric', minute: 'numeric', second: 'numeric' }),
            })}
          </span> : null}
        </div>
      </div>

      <RefreshHairline timer={timer} />
    </section>
  );
}

function RefreshHairline({ timer }: { timer: RefreshTimer }) {
  const { progress } = useCountdown(timer);
  return (
    <div className="relative mt-5 h-px overflow-hidden bg-[var(--polaris-line)] sm:mt-7">
      <span
        className="absolute inset-y-0 left-0 bg-[var(--polaris-ink)] opacity-25 transition-[width] duration-1000 ease-linear"
        style={{ width: `${Math.round(progress * 100)}%` }}
      />
    </div>
  );
}
