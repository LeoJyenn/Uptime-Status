/** Never infer a start from retries, a reporting interval or the last notification. */
export function recoveryDuration(since: number | null | undefined, at: number): { durationSec?: number } {
  return since != null && Number.isSafeInteger(since) && since > 0 && Number.isSafeInteger(at) && at > since
    ? { durationSec: at - since } : {};
}
