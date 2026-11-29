import { useSyncExternalStore } from "react";
import type { GridSpeech } from "./types";

export interface UnitSteps {
  onPrevUnit: () => void;
  onNextUnit: () => void;
  canPrevUnit: boolean;
  canNextUnit: boolean;
}

/**
 * The row's unit-step wiring for one key: the host's `onPrevUnit`/`onNextUnit`
 * and whether a neighbour exists, read from the playing unit's index. With no
 * units — nothing has arrived yet — neither direction is enabled. An index with
 * no playhead (a finished run) reads as the first unit, like the eye's label.
 */
export function useUnitSteps(speech: GridSpeech, key: string): UnitSteps {
  const progress = useSyncExternalStore(speech.subscribeProgress, () => speech.progressFor(key));
  const count = speech.unitsFor(key).length;
  const index = progress?.unitIndex ?? 0;
  return {
    onPrevUnit: () => speech.onPrevUnit(key),
    onNextUnit: () => speech.onNextUnit(key),
    canPrevUnit: count > 0 && index > 0,
    canNextUnit: count > 0 && index < count - 1,
  };
}
