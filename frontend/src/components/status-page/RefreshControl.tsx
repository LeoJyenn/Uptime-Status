import { useSyncExternalStore } from 'react';
import clsx from 'clsx';
import { Pause, Play, RefreshCw } from 'lucide-react';
import { useTranslations } from 'use-intl';
import { useRefreshTimer, type RefreshAction, type RefreshTimer } from './useRefreshTimer';

/** The countdown to the next refresh as a ring around the refresh glyph. / 刷新图标周围的圆环表示距下次刷新的倒计时。 */
export function CountdownRing({ progress, spinning }: { progress: number; spinning: boolean }) {
  const r = 7;
  const c = 2 * Math.PI * r;
  return (
    <span className="relative inline-flex h-[18px] w-[18px] items-center justify-center">
      <svg viewBox="0 0 18 18" className="absolute inset-0 -rotate-90" aria-hidden="true">
        <circle cx="9" cy="9" r={r} fill="none" strokeWidth="1.5" className="stroke-[var(--polaris-line-strong)]" />
        <circle
          cx="9"
          cy="9"
          r={r}
          fill="none"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeDasharray={c}
          strokeDashoffset={c * (1 - progress)}
          className="stroke-[var(--polaris-ink-2)] transition-[stroke-dashoffset] duration-1000 ease-linear"
        />
      </svg>
      <RefreshCw size={9} strokeWidth={2.5} className={clsx('relative', spinning && 'animate-spin')} />
    </span>
  );
}

type DisplayTimer = Pick<RefreshTimer, 'refreshing' | 'paused'> & { refresh: () => void; togglePause: () => void } & (
  Pick<RefreshTimer, 'clock'> | { secondsLeft: number; progress: number }
);
const noopSubscribe = () => () => {};
const zero = () => 0;

export function useCountdown(timer: DisplayTimer) {
  const clock = 'clock' in timer ? timer.clock : undefined;
  const snapshot = clock?.snapshot ?? zero;
  const left = useSyncExternalStore(clock?.subscribe ?? noopSubscribe, snapshot, snapshot);
  if ('secondsLeft' in timer) return timer;
  return {
    secondsLeft: Math.ceil(left / 1000),
    progress: timer.paused || !timer.clock.interval ? 0 : 1 - left / timer.clock.interval,
  };
}

export function RefreshControl({ timer, busy = false, labels, disabled = false }: {
  timer: DisplayTimer;
  busy?: boolean;
  disabled?: boolean;
  labels?: { toggle: string; action: string; loading: string; countdown: string };
}) {
  const t = useTranslations();
  const { progress, secondsLeft } = useCountdown(timer);
  const loading = timer.refreshing || busy;
  const toggle = labels?.toggle ?? (timer.paused ? t('presentation.resumeRefresh') : t('presentation.pauseRefresh'));
  const action = labels?.action ?? t('timer.refreshNow');
  return (
    <span className="inline-flex h-8 w-max max-w-full shrink-0 whitespace-nowrap items-center rounded-full border border-[var(--polaris-line)] bg-[var(--polaris-card)] p-0.5 shadow-[0_1px_2px_rgb(0_0_0/0.04)]">
      <button
        type="button"
        onClick={timer.togglePause}
        disabled={disabled}
        aria-pressed={timer.paused}
        aria-label={toggle}
        title={toggle}
        className="flex h-7 w-7 items-center justify-center rounded-full text-[var(--polaris-ink-3)] transition-colors hover:bg-[var(--polaris-hover)] hover:text-[var(--polaris-ink)]"
      >
        {timer.paused ? <Play size={13} /> : <Pause size={13} />}
      </button>
      <span className="mx-0.5 h-4 w-px bg-[var(--polaris-line)]" />
      <button
        type="button"
        onClick={timer.refresh}
        disabled={loading || disabled}
        aria-label={action}
        aria-busy={loading}
        title={action}
        className="flex h-7 items-center gap-2 rounded-full pr-3 pl-2 text-[12px] font-medium text-[var(--polaris-ink-2)] transition-colors hover:bg-[var(--polaris-hover)] hover:text-[var(--polaris-ink)] disabled:opacity-60"
      >
        <CountdownRing progress={timer.paused ? 0 : progress} spinning={loading} />
        {loading ? (
          labels?.loading ?? t('timer.refreshing')
        ) : timer.paused ? (
          action
        ) : (
          <span className="polaris-num">{labels?.countdown ?? t('timer.nextTime', { sec: secondsLeft })}</span>
        )}
      </button>
    </span>
  );
}

/** Keep one-second updates local to the control rather than re-rendering the list. */
export function TimedRefresh({ onRefresh, interval = 60_000, busy = false, initiallyPaused = false }: {
  onRefresh: RefreshAction; interval?: number; busy?: boolean; initiallyPaused?: boolean;
}) {
  const timer = useRefreshTimer(onRefresh, interval, null, { busy, initiallyPaused });
  return <RefreshControl timer={timer} busy={busy} />;
}
