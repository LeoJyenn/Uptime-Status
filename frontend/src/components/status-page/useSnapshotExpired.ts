import { useEffect, useState } from 'react';

// Age the browser snapshot, not individual checks: a healthy check may run only once per day.
// 页面数据与检测计划独立。暂停、离线及后台挂起期间不额外请求数据。
export const SNAPSHOT_TTL_MS = 3 * 60_000;

export function useSnapshotExpired(receivedAt?: number | null) {
  const deadline = receivedAt == null ? null : receivedAt + SNAPSHOT_TTL_MS;
  const [, wake] = useState(0);
  const expired = deadline !== null && Date.now() >= deadline;
  useEffect(() => {
    if (deadline === null || expired) return;
    let timer: number;
    const check = () => {
      window.clearTimeout(timer);
      const left = deadline - Date.now();
      if (left <= 0) wake(n => n + 1);
      else timer = window.setTimeout(check, Math.min(left, SNAPSHOT_TTL_MS));
    };
    check();
    document.addEventListener('visibilitychange', check);
    window.addEventListener('pageshow', check);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', check);
      window.removeEventListener('pageshow', check);
    };
  }, [deadline, expired]);
  return expired;
}
