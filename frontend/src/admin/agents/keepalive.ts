export const KEEPALIVE_DURATIONS = [0, 1800, 3600, 21600] as const;

export interface KeepaliveConfig {
  enabled: boolean;
  mode: 'smart' | 'fixed';
  target_centi: number;
  duration_secs: typeof KEEPALIVE_DURATIONS[number];
  resume: boolean;
}

export interface KeepaliveReport {
  revision: string | null;
  config: KeepaliveConfig;
  capacity_centi: number;
  running: boolean;
  natural_centi: number;
  extra_centi: number;
  expires_at: number | null;
  error: string | null;
}

export interface AgentKeepalive {
  reported: KeepaliveReport | null;
  reported_at: number | null;
  desired: KeepaliveConfig | null;
  desired_revision: string | null;
  allowed: boolean;
  start_expired?: boolean;
}

export interface KeepaliveEdit {
  revision: string | null;
  config: KeepaliveConfig;
}

const DEFAULT: KeepaliveConfig = { enabled: false, mode: 'smart', target_centi: 30, duration_secs: 0, resume: false };

export function sameKeepalive(a: KeepaliveConfig, b: KeepaliveConfig) {
  return a.enabled === b.enabled && a.mode === b.mode && a.target_centi === b.target_centi &&
    a.duration_secs === b.duration_secs && a.resume === b.resume;
}

// Only the agent can confirm execution. A saved revision is a request, not a reading.
// 只有探针能确认执行状态，保存成功并不代表已生效。
export function keepaliveState(remote: AgentKeepalive | null, edit: KeepaliveEdit | null, now: number) {
  const report = remote?.reported;
  const capacity = report && Number.isSafeInteger(report.capacity_centi) && report.capacity_centi > 0 ? report.capacity_centi : 0;
  const unconfirmed = remote?.desired_revision != null && remote.desired_revision !== report?.revision;
  const pending = unconfirmed && !remote?.start_expired;
  const expired = report?.error === 'keepalive_expired' || (report?.expires_at != null && report.expires_at <= now);
  const satisfied = report?.config.enabled && report.config.mode === 'smart' && report.extra_centi === 0 &&
    report.natural_centi >= report.config.target_centi;
  const status = pending ? 'pending' : !report ? 'waiting' : expired ? 'expired' : report.error ? 'error'
    : satisfied ? 'satisfied' : report.running ? 'running' : report.config.enabled ? 'inactive' : 'off';
  const source = (unconfirmed ? remote?.desired : report?.config) ?? remote?.desired ?? DEFAULT;
  const baseline = {
    ...source,
    enabled: source.enabled && (unconfirmed || !expired),
    target_centi: Math.min(capacity || DEFAULT.target_centi, Math.max(1, source.target_centi)),
  };
  const config = edit?.config ?? baseline;
  const conflict = edit !== null && (edit.revision !== remote?.desired_revision || config.target_centi > capacity);
  const stopping = baseline.enabled && !config.enabled;
  // Do not submit hidden edits on stop. Stopping may supersede an unacknowledged start.
  // 停止可覆盖待应用的启动请求，但不提交已折叠的编辑项。
  const submission = stopping ? { ...baseline, enabled: false, resume: false }
    : config.enabled && !pending && (remote?.start_expired || !sameKeepalive(config, baseline) || status === 'error' || status === 'inactive') ? config : null;
  return { report, capacity, pending, status, baseline, config, conflict, stopping, submission: conflict ? null : submission };
}
