import { useSyncExternalStore } from 'react';
import { useFormatter, useTranslations } from 'use-intl';
import { aiFailureInfo } from '../../../../shared/ai-failure';
import type { PublicAiModel } from '../../../../shared/ai-management';

// Keep elapsed time independent of fetches, even with auto-refresh paused.
const subscribers = new Set<() => void>();
let timer: number | undefined;
const tick = () => subscribers.forEach(notify => notify());
function subscribe(notify: () => void) {
  subscribers.add(notify);
  if (subscribers.size === 1) {
    timer = window.setInterval(tick, 15_000);
    document.addEventListener('visibilitychange', tick);
  }
  return () => {
    subscribers.delete(notify);
    if (!subscribers.size) {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', tick);
    }
  };
}

function useFailure(model: PublicAiModel) {
  const t = useTranslations('ai');
  const unit = useTranslations('detail');
  const format = useFormatter();
  const { failureSince, failureSinceEstimated, lastSuccessAt } = aiFailureInfo(model.live, model.recent);
  const elapsed = () => failureSince ? Math.max(0, Math.floor((Date.now() / 1000 - failureSince) / 60)) : 0;
  const minutes = useSyncExternalStore(subscribe, elapsed, elapsed);
  const date = (at: number | null) => at
    ? format.dateTime(new Date(at * 1000), { dateStyle: 'medium', timeStyle: 'medium' }) : '—';
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor(minutes / 60) % 24;
  const parts = [
    days && unit('days', { count: days }),
    hours && unit('hours', { count: hours }),
    !days && minutes % 60 && unit('minutes', { count: minutes % 60 }),
  ].filter(Boolean);
  const duration = parts.join(' ') || t('underMinute');
  const since = failureSinceEstimated ? t('orEarlier', { time: date(failureSince) }) : date(failureSince);
  const age = !failureSince ? '—' : failureSinceEstimated && !minutes ? t('durationUnknown')
    : t(failureSinceEstimated ? 'atLeast' : 'lasting', { duration });
  return { age, since, lastSuccess: date(lastSuccessAt) };
}

export function AiFailureAge({ model }: { model: PublicAiModel }) {
  const { age, since } = useFailure(model);
  return <span className="polaris-num whitespace-nowrap text-[var(--polaris-ink-3)]" title={since}>{age}</span>;
}

export function AiFailureDetails({ model }: { model: PublicAiModel }) {
  const { age, since, lastSuccess } = useFailure(model);
  const t = useTranslations('ai');
  const format = useFormatter();
  const fields = [
    [t('failureStart'), since],
    [t('failureDuration'), age],
    [t('failureCount'), format.number(model.live.consecutiveFailures)],
    [t('lastSuccess'), lastSuccess],
  ];
  return (
    <dl className="mt-5 grid grid-cols-2 gap-x-4 gap-y-3 rounded-xl border border-danger/15 bg-danger/[0.04] p-4 lg:grid-cols-4">
      {fields.map(([label, value]) => (
        <div key={label} className="min-w-0">
          <dt className="text-[12px] text-[var(--polaris-ink-3)]">{label}</dt>
          <dd className="polaris-num mt-1 text-[13px] font-medium text-[var(--polaris-ink)]">{value}</dd>
        </div>
      ))}
    </dl>
  );
}
