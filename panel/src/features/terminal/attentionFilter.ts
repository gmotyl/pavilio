import type { ActivityState } from "./useTerminalActivityChannel";

/**
 * Sessions the attention filter shows: busy or attention ones, plus the
 * focused one even when idle so focus never vanishes. Keeps session order.
 */
export function attentionFilterKeep(
  sessions: readonly { id: string }[],
  focusedId: string | null,
  activityOf: (id: string) => ActivityState,
): string[] {
  return sessions
    .map((s) => s.id)
    .filter((id) => id === focusedId || activityOf(id) !== "idle");
}

/** Busy subset of the keep set — the sessions that carry the wave. */
export function attentionFilterWaveIds(
  keep: readonly string[],
  activityOf: (id: string) => ActivityState,
): string[] {
  return keep.filter((id) => activityOf(id) === "busy");
}
