import { monitorJumpUrl, monitorJumpVisibility } from '../../../../../shared/monitor-jump';
import { parseOptions, type Monitor } from '../../types';

type JumpMonitor = Pick<Monitor, 'type' | 'target' | 'options_json'>;

/** Jump permissions are presentation-only metadata, not monitor access control. */
export function monitorJumpFields(monitor: JumpMonitor, admin = false) {
  const jump_visibility = monitorJumpVisibility(parseOptions<{ jump_visibility?: unknown }>(monitor.options_json).jump_visibility);
  const jump_url = monitor.type === 'http' ? monitorJumpUrl(monitor.target) : null;
  return { jump_visibility, ...(admin ? { jump_url } : jump_visibility === 'public' && jump_url ? { jump_url } : {}) };
}

/** Top-level input is authoritative; old clients replacing options cannot reset permissions. */
export function storeMonitorJumpVisibility(json: string, value: unknown, stored?: string): string {
  const previous = stored ? parseOptions<{ jump_visibility?: unknown }>(stored).jump_visibility : undefined;
  return JSON.stringify({ ...parseOptions<Record<string, unknown>>(json), jump_visibility: monitorJumpVisibility(value === undefined ? previous : value) });
}

export function validMonitorJumpVisibility(value: unknown): value is 'private' | 'public' {
  return value === 'private' || value === 'public';
}

/** Remove only UI permission metadata; preserve legacy serialization when absent. */
export function monitorProbeOptions(json: string): string {
  const options = parseOptions<Record<string, unknown>>(json);
  if (!Object.hasOwn(options, 'jump_visibility')) return json;
  delete options.jump_visibility;
  return JSON.stringify(options);
}
