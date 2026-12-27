import { resolveNotificationLanguage } from '../../../../../shared/notification-language';
// Both backends consume this exact catalog. Go embeds it from its own package at build time.
import words from '../../../../go/internal/polaris/alert-copy.json';
import { notificationCopy } from './locales';
import type { NotificationRoutingEvent } from '../../../../../shared/notification-policy';

/** What happened, for the message body. / 消息正文所需的事件信息。 */
export interface NotifyEvent extends NotificationRoutingEvent {
  /** Presentation metadata only; never use for dispatch, scope checks or deduplication. */
  durationSec?: number;
  aiChannelName?: string;
  barkAgentId?: string;
  resourceRule?: string;
  resourceValue?: number;
  resourceThreshold?: number;
  location?: string;
  isTest?: boolean;
  agentId?: string;
  subscriptionLastSuccessAt?: number | null;
  subscriptionAffectedItems?: number;
  subscriptionItemId?: string;
  syncRevision?: string;
  aiModelId?: string;
  aiRevision?: string;
  aiChannelRevision?: string;
  notificationChannelIds?: string[];
  monitorName: string;
  monitorTarget: string;
  monitorType: string;
  /** Stable monitor identity for outbox deduplication; synthetic callers may use monitorName. / 用于发件箱去重的稳定监控标识；合成调用方可使用 monitorName。 */
  monitorId?: string;
  eventKey?: string;
  /** Notification status: 0 down, 1 up, 2 warn; PENDING transitions are not sent. / 通知状态：0 故障、1 正常、2 警告；不发送 PENDING 状态变化。 */
  status: 0 | 1 | 2;
  /** Previous status, or undefined on a monitor's first ever reading. / 之前的状态；监控首次观测时为 undefined。 */
  prevStatus?: 0 | 1 | 2;
  /** The check's message (may name the add-on that caused it). / 检查消息（可能指出产生消息的附加检查）。 */
  message: string;
  statusCode?: number;
  latencyMs?: number | null;
  /** epoch seconds / Unix 时间戳（秒） */
  at: number;
  /** Group UUID for scope filtering; null or omission means ungrouped. / 用于范围过滤的分组 UUID；null 或省略表示未分组。 */
  groupId?: string | null;
}

export const STATE_LABEL: Record<0 | 1 | 2, string> = { 0: 'DOWN', 1: 'UP', 2: 'WARN' };

// Telegram HTML requires escaping; replace ampersands first to avoid double escaping.
export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

type Copy = typeof words['en-US'];

function duration(seconds: number | undefined, c: Copy): string {
  if (seconds == null || !Number.isSafeInteger(seconds) || seconds <= 0) return '';
  const d = Math.floor(seconds / 86400), h = Math.floor(seconds / 3600) % 24;
  const m = Math.floor(seconds / 60) % 60, s = seconds % 60;
  const n = (x: number, pad: number) => pad ? String(x).padStart(2, '0') : String(x);
  return `${c.duration} ` + [d ? d + c.day : '', d || h ? n(h, d) + c.hour : '',
    d || h || m ? n(m, d || h) + c.minute : '', d ? '' : n(s, h || m) + c.second].join('');
}

export function category(e: NotifyEvent): 'monitors' | 'ai' | 'agents' | 'resources' | 'sync' {
  if (e.eventKind === 'subscription_sync') return 'sync';
  if (e.eventKind === 'agent_resource' || e.eventKey?.startsWith('resource:') || e.resourceRule
    || (e.monitorType === 'agent' && (e.status === 2 || (e.status === 1 && e.prevStatus === 2)))) return 'resources';
  if (e.monitorType === 'ai' || e.monitorType === 'subscription_model' || e.aiModelId || e.eventKind === 'ai_state') return 'ai';
  return e.monitorType === 'agent' ? 'agents' : 'monitors';
}

// Only short display labels reach the lock screen. Raw URLs, request bodies and stack traces do not.
function label(value?: string, max = 52): string {
  const text = (value ?? '').replace(/[\s\p{Cc}\p{Cf}]+/gu, ' ').trim();
  if (/[:/]\/|[?&#@]|\b(?:bearer|authorization|cookie|api[_-]?key|token|secret|password)\s*[:= ]|\bsk-[\w-]{8,}/i.test(text)) return '';
  const chars = Array.from(text);
  return chars.length <= max ? text : chars.slice(0, max - 1).join('') + '…';
}

function resourceInfo(e: NotifyEvent, c: Copy): [string, string] {
  const name = e.resourceRule || e.eventKey?.split(':')[1];
  if (name === 'cpu' || name === 'memory' || name === 'disk' || name === 'load') {
    const unit = name === 'load' ? '' : '%';
    if (e.resourceValue != null && Number.isFinite(e.resourceValue)) {
      const threshold = e.resourceThreshold;
      return [c[name], `${e.resourceValue.toFixed(1)}${unit}` + (threshold != null && Number.isFinite(threshold) ? ` ≥ ${threshold}${unit}` : '')];
    }
    // Queued events from older panels have no numerical fields.
    const match = /^(?:cpu|memory|disk|load) (?:recovered to )?(\d+(?:\.\d+)?)(?: exceeded (\d+(?:\.\d+)?))?$/.exec(e.message);
    return [c[name], match ? `${match[1]}${unit}` + (match[2] ? ` ≥ ${match[2]}${unit}` : '') : ''];
  }
  if (name === 'traffic' || e.eventKey?.startsWith('traffic:')) return [c.traffic, /^Traffic usage (\d+(?:\.\d+)?%)/.exec(e.message)?.[1] ?? ''];
  if (e.eventKey?.startsWith('billing:')) {
    const end = e.eventKey.lastIndexOf(':');
    const epoch = Date.parse(e.eventKey.slice('billing:'.length, end));
    return [c.billing, Number.isFinite(epoch) ? `${c.expires} ${beijing(epoch / 1000).slice(0, 10)}` : ''];
  }
  return [name === 'billing' ? c.billing : c.resources, ''];
}

function beijing(seconds: number) {
  return new Date((seconds + 28800) * 1000).toISOString().slice(0, 19).replace('T', ' ');
}

function diagnostic(e: NotifyEvent, c: Copy, code: number): string {
  const text = e.message ?? '';
  const expiry = /· expires (\d{4}-\d{2}-\d{2}) · (-?\d{1,6}) days left/i.exec(text);
  if (expiry) return `${/SSL:/i.test(text) ? 'SSL · ' : ''}${c.expires} ${expiry[1]} · ${expiry[2]}${c.day}`;
  if (e.status === 1) return '';
  if (/quota_exhausted/i.test(text)) return c.quota;
  if (code === 429 || /rate_limit/i.test(text)) return c.limited;
  if (code === 401 || code === 403 || /authentication|permission_denied/i.test(text)) return c.auth;
  if (code === 408 || code === 504 || /timeout|timed out|deadline exceeded|超时/i.test(text)) return c.timeout;
  if (/network|connect|ECONN|DNS|fetch failed|no such host/i.test(text)) return c.connection;
  if (code === 503) return 'Service Unavailable';
  if (/invalid_response|response_mismatch|schema_mismatch|invalid_embedding|invalid_tool_call/i.test(text)
    || (category(e) === 'ai' && e.status === 0 && code >= 200 && code < 300)) return c.badResponse;
  return e.status === 0 && code < 400 ? c.httpError : '';
}

function join(parts: (string | undefined | false)[], sep = ' · '): string {
  return parts.filter(Boolean).join(sep);
}

// A single resource can recover while a different rule keeps the agent in WARN.
export function isRecovery(e: NotifyEvent): boolean {
  return e.status === 1 || /^resource:[^:]+:recovery$/.test(e.eventKey ?? '');
}

/** One renderer for every provider. Transport code only handles formatting and delivery. */
export function renderAlert(e: NotifyEvent, language?: string) {
  const lang = resolveNotificationLanguage(language), c = words[lang], copy = notificationCopy(lang);
  const when = beijing(e.at).slice(5);
  if (e.isTest) return { title: `🔵 ${c.test}`, body: join([copy.testBody, when], '\n') };
  const kind = category(e), ok = isRecovery(e);
  const name = label(e.monitorName) || c[kind];
  const badge = ok ? '🟢' : e.status === 2 ? '🟠' : '🔴';
  const elapsed = ok ? duration(e.durationSec, c) : '';
  const [rule, reading] = kind === 'resources' ? resourceInfo(e, c) : ['', ''];
  function state() {
    if (!ok && e.status === 2) return copy.warn;
    if (e.status === 1 && e.prevStatus == null) return copy.up;
    if (kind === 'agents') return ok ? c.online : c.offline;
    if (kind === 'ai') return ok ? c.aiUp : c.aiDown;
    return ok ? c.serviceUp : c.serviceDown;
  }
  const heading = kind === 'sync' ? (ok ? copy.syncRecovered : copy.syncFailed).replace('{name}', () => name)
    : join([name, rule, state()]);
  let first = '', second = '';
  if (kind === 'sync') {
    if (e.subscriptionAffectedItems != null) first = copy.syncAffected.replace('{value}', String(e.subscriptionAffectedItems));
    if (e.subscriptionLastSuccessAt) second = copy.syncLastSuccess.replace('{value}', beijing(e.subscriptionLastSuccessAt));
  } else if (kind === 'resources' || kind === 'agents') {
    // Agent samples are resource usage, never response time.
    first = join([label(e.location, 40), reading, kind === 'agents' && e.status === 0 && c.heartbeat]);
  } else {
    const code = e.statusCode && Number.isInteger(e.statusCode) && e.statusCode >= 100 && e.statusCode <= 599
      ? e.statusCode : Number(/\bHTTP ([1-5]\d\d)\b/i.exec(e.message)?.[1] ?? 0);
    const channel = kind === 'ai' && label(e.aiChannelName, 36);
    first = join([channel && `${c.channel} ${channel}`, code > 0 && `HTTP ${code}`, diagnostic(e, c, code)]);
    if (e.latencyMs != null && Number.isFinite(e.latencyMs) && e.latencyMs >= 0) {
      second = `${c.latency} ${Math.round(e.latencyMs)} ms`;
    }
  }
  return { title: `${badge} ${heading}`, body: join([first, join([second, elapsed]), when], '\n') };
}

export function buildMessage(event: NotifyEvent, language?: string): string {
  const { title, body } = renderAlert(event, language);
  return `${title}\n${body}`;
}
