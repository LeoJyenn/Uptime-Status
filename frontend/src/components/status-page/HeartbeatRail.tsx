import type { Heartbeat } from '@/types/monitor';
import { useTranslations } from 'use-intl';
import { HistoryRail } from './HistoryRail';
import { STATUS_KEY, beatStatus } from './status';

export function HeartbeatRail({
  beats,
  max = 40,
  className,
  height = 'h-6',
}: {
  beats: Heartbeat[];
  max?: number;
  className?: string;
  height?: string;
}) {
  const t = useTranslations();
  return (
    <HistoryRail
      items={beats}
      max={max}
      height={height}
      className={className}
      label={t(beats.length ? 'common.quick.recentChecks' : 'detail.noAvailability')}
      status={beatStatus}
      describe={beat => {
        const time = new Date(beat.time);
        return {
          time: Number.isFinite(time.getTime()) ? time : beat.time,
          status: t(STATUS_KEY[beatStatus(beat)]),
          latency: beat.ping,
          detail: beat.msg,
        };
      }}
    />
  );
}
