import { resolveNotificationLanguage } from '../../../../../shared/notification-language';
import words from '../../../../go/internal/polaris/alert-copy.json';
import { category, isRecovery, renderAlert, type NotifyEvent } from './message';

type Options = Record<string, string>;
const levels = ['critical', 'timeSensitive', 'active', 'passive'];
const sounds = ['healthnotification', 'bell', 'chime', 'default'];
const flags = ['true', 'false'];
const choices: Record<string, string[]> = {
  fault_level: levels, recovery_level: levels,
  fault_sound: sounds, recovery_sound: sounds, auto_group: flags,
};

// Accept only an explicit panel origin. Never build links from the check target or request Host.
function panelOrigin(value?: string): string | undefined {
  const raw = value?.trim();
  if (!raw || !/^https:\/\/(?:\[[\da-f:.]+\]|[^\s\\/?#@:%]+)(?::\d+)?\/?$/i.test(raw)) return;
  try {
    const url = new URL(raw);
    if (url.hostname && url.pathname === '/' && !url.username && !url.password) return url.origin;
  } catch { return; }
}

export function validBarkOptions(config: Options): boolean {
  return Object.entries(choices).every(([key, allowed]) => config[key] === undefined || allowed.includes(config[key]))
    && (!config.panel_origin?.trim() || !!panelOrigin(config.panel_origin));
}

function detailLink(config: Options, e: NotifyEvent): string | undefined {
  const base = panelOrigin(config.panel_origin);
  if (!base || e.isTest || e.subscriptionId || e.subscriptionItemId || e.sourceType === 'subscription'
    || e.monitorId?.startsWith('subscription:') || e.monitorType?.startsWith('subscription_') || e.eventKind === 'subscription_sync') return;
  const id = (s?: string) => s && /^[a-zA-Z0-9_:-]{1,180}$/.test(s) ? encodeURIComponent(s) : undefined;
  const agent = id(e.barkAgentId ?? e.agentId);
  const model = id(e.aiModelId), channel = id(e.aiChannelId);
  if (e.monitorType === 'ai' || e.aiModelId) return channel && model ? `${base}/admin/ai/${channel}?model=${model}` : undefined;
  if (agent) return `${base}/admin/agents/${agent}`;
  const monitor = id(e.monitorId);
  return monitor ? `${base}/admin?monitor=${monitor}` : undefined;
}

export function barkPayload(config: Options, event: NotifyEvent) {
  const lang = resolveNotificationLanguage(config.language);
  const recovery = isRecovery(event);
  const phase = recovery ? 'recovery' : 'fault';
  let level = levels.includes(config[`${phase}_level`]) ? config[`${phase}_level`] : (recovery ? 'active' : 'critical');
  let sound = sounds.includes(config[`${phase}_sound`]) ? config[`${phase}_sound`] : (recovery ? 'chime' : 'healthnotification');
  if (event.isTest) { level = 'active'; sound = 'default'; }
  else if (event.status === 2 && !recovery) { level = 'timeSensitive'; sound = 'bell'; }
  const group = config.group?.trim() || (config.auto_group !== 'false' ? `Uptime · ${words[lang][category(event)]}` : undefined);
  const icon = config.icon?.trim(), url = detailLink(config, event);
  return { ...renderAlert(event, lang), level, ...(level !== 'passive' && sound !== 'default' ? { sound } : {}),
    ...(group ? { group } : {}), ...(icon ? { icon } : {}), ...(url ? { url } : {}) };
}
