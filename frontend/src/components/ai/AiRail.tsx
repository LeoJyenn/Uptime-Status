import { HistoryRail } from '@/components/status-page/HistoryRail';
import { useTranslations } from 'use-intl';
import type { AiRecentCheck } from '../../../../shared/ai-management';
import { formatTpsValue, formatTtftMs } from './performance';

function checkStatus(check: AiRecentCheck) {
  return check.outcome === 'ok' ? 'up' : 'down';
}

export function AiRail({ checks, max = 40, height = 'h-6', className }: {
  checks: AiRecentCheck[] | undefined;
  max?: number;
  height?: string;
  className?: string;
}) {
  const t = useTranslations('ai');
  return (
    <HistoryRail
      items={checks ?? []}
      max={max}
      height={height}
      className={className}
      label={checks?.length ? t('railLabel', { count: Math.min(max, checks.length) }) : t('railEmpty')}
      status={checkStatus}
      describe={check => {
        const ttft = formatTtftMs(check.ttftMs);
        const tps = formatTpsValue(check.tps);
        return {
          time: new Date(check.checkedAt * 1000),
          status: t(`outcomes.${check.outcome}`),
          latency: check.latencyMs,
          http: check.statusCode,
          detail: [
            ttft ? t('metricTtft', { value: ttft }) : null,
            tps ? t('metricTps', { value: tps }) : null,
          ].filter(Boolean).join(' · '),
        };
      }}
    />
  );
}

/** Latency of the recent successful checks, for sparklines; failures are gaps. / 最近成功检查的耗时，供趋势线使用；失败记为缺口。 */
export function recentLatency(checks: AiRecentCheck[] | undefined, max = 40): Array<number | null> {
  return (checks ?? []).slice(-max).map((check) => (check.outcome === 'ok' ? check.latencyMs : null));
}
