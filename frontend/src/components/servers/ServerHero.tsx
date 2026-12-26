import { StatusHeroLayout, type StatusPart } from '@/components/status-page/StatusHero';
import type { RefreshTimer } from '@/components/status-page/useRefreshTimer';
import type { SystemStatus } from '@/lib/monitor-status';
import { useMemo, type ReactNode } from 'react';
import { useTranslations } from 'use-intl';
import type { PublicServer } from '../../../../shared/public-servers';
import { fleetSummary } from './model';

const HEADLINE: Record<SystemStatus, string> = {
  normal: 'allClear',
  warning: 'fleetWarning',
  error: 'fleetOffline',
  unknown: 'fleetUnknown',
};

/** Use the same unfiltered fleet and critical threshold as FleetStrip. */
export function ServerHero({ servers, loading, timer, actions }: {
  servers: PublicServer[];
  loading: boolean;
  timer: RefreshTimer;
  actions: ReactNode;
}) {
  const t = useTranslations('presentation');
  const { total, online, offline, unknown, attention } = useMemo(() => fleetSummary(servers), [servers]);
  const status: SystemStatus = !total || unknown === total ? 'unknown'
    : offline === total ? 'error'
    : attention || unknown ? 'warning' : 'normal';
  const parts: StatusPart[] = [];
  if (offline) parts.push({ key: 'down', dot: 'bg-danger', label: t('offline'), n: offline });
  if (unknown) parts.push({ key: 'unknown', dot: 'bg-default-300', label: t('unknown'), n: unknown });
  if (total) parts.push({ key: 'up', dot: 'bg-success', label: t('online'), n: online });
  // High load is a subset of online machines, not another availability state.
  const critical = attention - offline;
  if (critical) parts.push({ key: 'critical', dot: 'bg-warning', label: t('highLoad'), n: critical });

  return (
    <StatusHeroLayout
      status={status} loading={loading} timer={timer} actions={actions} parts={parts}
      headline={total ? t(HEADLINE[status]) : t('empty')}
      totalLabel={t('machineCount', { n: total })}
    />
  );
}
