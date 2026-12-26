import { AGENT_TELEMETRY_DEFAULTS, parseAgentRuntimeConfig, sameAgentRuntimeConfig, type AgentConfigurationState, type AgentRuntimeConfig } from '../../../../shared/agent-runtime-config';

export interface ConfigEdit {
  draft: AgentRuntimeConfig | null;
  baseline: AgentRuntimeConfig | null;
  revision: string | null;
}

export function withTelemetryDefaults(config: AgentRuntimeConfig | null): AgentRuntimeConfig | null {
  return config ? { ...AGENT_TELEMETRY_DEFAULTS, ...config } : null;
}

export function configDirty(edit: ConfigEdit): boolean {
  return JSON.stringify(edit.draft) !== JSON.stringify(edit.baseline);
}

export function syncConfigEdit(edit: ConfigEdit | null, remote: AgentConfigurationState): ConfigEdit {
  if (edit && configDirty(edit)) return edit;
  const config = withTelemetryDefaults(remote.desired ?? remote.current);
  return { draft: config, baseline: config, revision: remote.desired_revision };
}

export function configEditConflicts(edit: ConfigEdit | null, remote: AgentConfigurationState | null): boolean {
  return edit !== null && remote !== null && configDirty(edit) && edit.revision !== remote.desired_revision;
}

/** 规范化比较草稿与基线：键顺序/默认值差异不算改动，未编辑的无效远程配置不阻断本地保存。 / Compare draft and baseline normalized: key order/defaults are not changes, and an untouched invalid remote config must not block local saves. */
export function configEditState(edit: ConfigEdit | null): { changed: boolean; invalid: boolean; configuration: AgentRuntimeConfig | null } {
  if (!edit || !configDirty(edit)) return { changed: false, invalid: false, configuration: parseAgentRuntimeConfig(edit?.draft) };
  const configuration = parseAgentRuntimeConfig(edit.draft);
  if (!configuration) return { changed: false, invalid: true, configuration: null };
  const baseline = parseAgentRuntimeConfig(edit.baseline);
  return { changed: !baseline || !sameAgentRuntimeConfig(configuration, baseline), invalid: false, configuration };
}
