import { useSyncExternalStore } from "react";
import { subscribeUnitCache, unitCacheState } from "./segmentState";
import type { GridSpeech } from "./types";

/** The readings the unit steps and the underline draw, and the steps themselves. */
export type UnitSpeech = Pick<
  GridSpeech,
  | "onNextUnit"
  | "onPrevUnit"
  | "progressFor"
  | "runRangeFor"
  | "subscribeProgress"
  | "unitDurationsFor"
  | "unitsFor"
>;

interface UnitSteps {
  onPrevUnit: () => void;
  onNextUnit: () => void;
  canPrevUnit: boolean;
  canNextUnit: boolean;
  /**
   * The next unit exists but is still being synthesized (`warming`, the state
   * the buffering underline draws red). Never true when `canNextUnit` is false.
   */
  nextUnitLoading: boolean;
}

/** Monotonic cache-change counter: the snapshot that re-renders on cache news. */
let cacheVersion = 0;
function subscribeCacheVersion(onStoreChange: () => void): () => void {
  return subscribeUnitCache(() => {
    cacheVersion += 1;
    onStoreChange();
  });
}
const readCacheVersion = () => cacheVersion;

/**
 * The transport's unit-step wiring for one key: the host's `onPrevUnit`/`onNextUnit`
 * and whether a neighbour exists in the run's part — in the whole answer when
 * nothing runs — read from the playing unit's index. With no
 * units — nothing has arrived yet — neither direction is enabled. An index with
 * no playhead (a finished run) reads as the first unit.
 */
export function useUnitSteps(speech: UnitSpeech, key: string, voice: string): UnitSteps {
  // Told, not asked: synthesis finishing must flip ▶ back to green even while
  // the playhead is paused (same reason the transport subscribes).
  useSyncExternalStore(subscribeCacheVersion, readCacheVersion);
  const progress = useSyncExternalStore(speech.subscribeProgress, () => speech.progressFor(key));
  const range = useSyncExternalStore(speech.subscribeProgress, () => speech.runRangeFor(key));
  const { from, to } = range ?? { from: 0, to: speech.unitsFor(key).length };
  const index = progress?.unitIndex ?? from;
  const canNextUnit = index < to - 1;
  const next = canNextUnit ? index + 1 : -1;
  // The underline's own rule for a unit ahead of the playhead: the cache's
  // answer, unless the unit has already been measured (played).
  const nextUnitLoading =
    canNextUnit &&
    !speech.unitDurationsFor(key).has(next) &&
    unitCacheState(key, speech.unitsFor(key)[next], voice) === "warming";
  return {
    onPrevUnit: () => speech.onPrevUnit(key),
    onNextUnit: () => speech.onNextUnit(key),
    canPrevUnit: to > from && index > from,
    canNextUnit,
    nextUnitLoading,
  };
}
