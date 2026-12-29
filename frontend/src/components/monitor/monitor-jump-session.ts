import { isAuthSignedOut } from '@/auth/session-events';
import { monitorJumpUrl } from '../../../../shared/monitor-jump';

export type MonitorJumpLinks = ReadonlyMap<number, string>;
type JumpFetch = (input: string, init: RequestInit) => Promise<Response>;

/** Public-shell session probe: no console provider, redirects, SWR cache or monitor secrets. */
export function createMonitorJumpSession(fetcher: JumpFetch, publish: (links: MonitorJumpLinks) => void) {
  let generation = 0;
  let authenticated = false;
  let controller: AbortController | undefined;
  const clear = () => {
    generation++;
    authenticated = false;
    controller?.abort();
    controller = undefined;
    publish(new Map());
  };
  const refresh = async () => {
    if (isAuthSignedOut()) { clear(); return; }
    const current = ++generation;
    controller?.abort();
    const request = new AbortController();
    controller = request;
    let accepted = false;
    const init: RequestInit = { credentials: 'include', cache: 'no-store', signal: request.signal, headers: { accept: 'application/json' } };
    const timeout = globalThis.setTimeout(() => request.abort(), 10000);
    try {
      // Raw fetch intentionally avoids the console client's setup/login redirect policy.
      const sessionResponse = await fetcher('/api/auth/session', init);
      if (!sessionResponse.ok || current !== generation) return;
      const session: unknown = await sessionResponse.json();
      if (!session || typeof session !== 'object' || !('authenticated' in session) || session.authenticated !== true || current !== generation) return;
      // Every authenticated session is an administrator in the existing auth architecture.
      const response = await fetcher('/api/monitors/jump-links', init);
      if (!response.ok || current !== generation) return;
      const payload: unknown = await response.json();
      if (!payload || typeof payload !== 'object' || !('links' in payload) || !Array.isArray(payload.links) || current !== generation) return;
      const links = new Map<number, string>();
      for (const link of payload.links) {
        if (!link || typeof link !== 'object' || !Number.isSafeInteger(link.id) || link.id <= 0) continue;
        const url = monitorJumpUrl(link.jump_url);
        if (url) links.set(link.id, url);
      }
      if (current === generation && !request.signal.aborted && !isAuthSignedOut()) {
        authenticated = true;
        accepted = true;
        publish(links);
      }
    } catch { /* Unresolved, expired or unavailable authorization always hides private buttons. */ }
    finally {
      globalThis.clearTimeout(timeout);
      if (current === generation && !accepted) clear();
    }
  };
  return { clear, refresh, isAuthenticated: () => authenticated, dispose: () => { generation++; controller?.abort(); } };
}
