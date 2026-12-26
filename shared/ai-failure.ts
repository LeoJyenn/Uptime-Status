export interface AiFailurePoint { checkedAt: number; outcome: string }
export interface AiFailureState { failureSince: number | null; failureSinceEstimated: boolean; lastSuccessAt: number | null }

type Live = Partial<AiFailureState> & {
  checkedAt?: number | null;
  outcome?: string | null;
  consecutiveFailures?: number;
};

/** Legacy history is oldest first. Never extrapolate from the check interval. */
export function aiFailureInfo(live: Live, recent: readonly AiFailurePoint[] = []): AiFailureState {
  let lastSuccessAt = live.lastSuccessAt || null;
  const count = live.consecutiveFailures ?? 0;
  if (live.outcome === 'ok' || count <= 0) {
    if (live.outcome === 'ok' && live.checkedAt) lastSuccessAt = live.checkedAt;
    return { failureSince: null, failureSinceEstimated: false, lastSuccessAt };
  }
  if (live.failureSince && live.failureSince > 0) {
    return { failureSince: live.failureSince, failureSinceEstimated: live.failureSinceEstimated === true, lastSuccessAt };
  }
  let first = recent.length;
  while (first > 0 && recent[first - 1].outcome !== 'ok') first--;
  if (first && !lastSuccessAt) lastSuccessAt = recent[first - 1].checkedAt || null;
  // A legacy entry with no recent series still has one known observation.
  const start = Math.max(first, recent.length - count);
  const since = recent[start]?.checkedAt || live.checkedAt || null;
  const observed = Math.max(1, recent.length - start);
  return { failureSince: since, failureSinceEstimated: since !== null && observed < count, lastSuccessAt };
}

/** Updates a known observation; skipped checks must not call this function. */
export function updateAiFailureState(state: AiFailureState, point: AiFailurePoint): AiFailureState {
  if (point.outcome === 'ok') return { failureSince: null, failureSinceEstimated: false, lastSuccessAt: point.checkedAt };
  return { failureSince: state.failureSince ?? point.checkedAt, failureSinceEstimated: state.failureSince == null ? false : state.failureSinceEstimated, lastSuccessAt: state.lastSuccessAt };
}
