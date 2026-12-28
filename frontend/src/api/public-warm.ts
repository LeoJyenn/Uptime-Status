import { mutate } from 'swr';

// Only public GETs participate. Never mutate SWR while its own read is pending:
// doing so could discard the real error or overwrite a newer manual refresh.
const pending = new Map<string, { promise: Promise<unknown>; joined: boolean }>();
const warmed = new Map<string, number>();
let active = 0;

export function recentlyWarmed(key: string | null, ttl = 3000) {
  if (!key) return false;
  const at = warmed.get(key);
  return at !== undefined && Date.now() - at < ttl;
}

export function hasPublicRequest(key: string) {
  return pending.has(key) || recentlyWarmed(key);
}

export function readPublic<T>(key: string, load: () => Promise<T>): Promise<T> {
  warmed.delete(key);
  const hit = pending.get(key);
  if (hit) {
    hit.joined = true;
    return hit.promise as Promise<T>;
  }
  const promise = load().finally(() => pending.delete(key));
  pending.set(key, { promise, joined: true });
  return promise;
}

export async function warmPublic<T>(key: string, load: () => Promise<T>, ttl: number, force = false) {
  if (active >= 2 || pending.has(key) || (!force && recentlyWarmed(key, ttl))) return false;
  active++;
  try {
    const task = { promise: load(), joined: false };
    pending.set(key, task);
    const data = await task.promise;
    pending.delete(key);
    warmed.delete(key);
    if (warmed.size >= 32) warmed.delete(warmed.keys().next().value!);
    warmed.set(key, Date.now());
    if (!task.joined) await mutate(key, data, { revalidate: false });
    return true;
  } catch {
    pending.delete(key);
    warmed.delete(key);
    return false;
  } finally {
    active--;
  }
}
