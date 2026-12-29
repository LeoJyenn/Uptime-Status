import { hasNonCanonicalHttpIPv4, isMonitorHostname } from './monitor-hostname';

export type MonitorJumpVisibility = 'private' | 'public';

/** Legacy/malformed settings fail closed. This controls a button, not access to the target. */
export function monitorJumpVisibility(value: unknown): MonitorJumpVisibility {
  return value === 'public' ? 'public' : 'private';
}

/**
 * Reuse only an unambiguous, credential-free HTTP(S) target. Never derive a link by stripping
 * query parameters or fragments: that can both disclose credentials and change its meaning.
 * This is not a secret scanner (a path can itself contain a secret) or a server-side fetch policy.
 * 仅复用明确且不含凭证的 HTTP(S) 地址；不删除参数后拼出另一个地址，也不作为后端抓取规则。
 */
export function monitorJumpUrl(target: unknown): string | null {
  if (typeof target !== 'string' || !/^https?:\/\//i.test(target)) return null;
  if (/[\s\u0000-\u001f\u007f-\u009f\\?#]/u.test(target)) return null;
  if (/%(?![a-f\d]{2})/i.test(target) || /%(?:0[0-9a-f]|1[0-9a-f]|7f|5c)/i.test(target)) return null;
  const authority = target.match(/^https?:\/\/([^/]+)/i)?.[1];
  if (!authority || /[@%]/.test(authority) || hasNonCanonicalHttpIPv4(target)) return null;
  try {
    const url = new URL(target);
    if (!['http:', 'https:'].includes(url.protocol) || !url.hostname || url.username || url.password || url.search || url.hash) return null;
    const hostname = url.hostname.replace(/^\[|\]$/g, '');
    if (!isMonitorHostname(hostname)) return null;
    // WHATWG also accepts legacy numeric IPv4 forms. Do not silently redirect these spellings.
    if (/^\d+(?:\.\d+){3}$/.test(url.hostname)) {
      const rawHost = authority.split(':')[0];
      if (rawHost !== url.hostname) return null;
    }
    return target;
  } catch {
    return null;
  }
}
