import { currentMonitorStatus } from '@/lib/monitor-status';
import type { HeartbeatData, Monitor, MonitorFilterStatus } from '@/types/monitor';

export const filterMonitorByStatus = (
  monitor: Monitor,
  filterStatus: MonitorFilterStatus,
  heartbeatList: HeartbeatData
) => {
  if (filterStatus === 'all') return true;
  return currentMonitorStatus(monitor, heartbeatList[monitor.id]) === filterStatus;
};
