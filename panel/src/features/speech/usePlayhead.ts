/**
 * The speech host's side of the playhead store (`playhead.ts`): mirrors the
 * player's readings in, and hands them out per cell.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPlayhead, type Playhead } from "./playhead";
import { NO_UNITS, type Preparations } from "./preparations";
import { unitInSplit } from "./runUnit";
import type { RunReadings } from "./speechHostTypes";
import type { GridSpeech } from "./types";
import type { SpeechPlayer, SpeechProgress } from "./useSpeechPlayer";
import { utteranceUnderCursor } from "./utteranceQueue";

interface PlayheadReadings
  extends Pick<
    GridSpeech,
    "progressFor" | "runRangeFor" | "subscribeProgress" | "unitDurationsFor"
  > {
  handOver: Playhead["handOver"];
  runReadings: RunReadings;
}

export function usePlayhead(
  { progress, speakingSessionId, unitDurations }: SpeechPlayer,
  queueFor: GridSpeech["queueFor"],
  runUnitsOf: Preparations["runUnitsOf"],
): PlayheadReadings {
  const [playhead] = useState<Playhead>(createPlayhead);
  useEffect(() => {
    playhead.mirror({ progress, unitDurations, speakingSessionId });
  }, [playhead, progress, speakingSessionId, unitDurations]);

  // All three depend on `queueFor`: a reading belongs to an utterance, not to a
  // cell, and the cursor says which one the bar is on. It moves with a queue,
  // not on the clock.
  const underIn = useCallback(
    (sessionId: string): string | null => utteranceUnderCursor(queueFor(sessionId))?.id ?? null,
    [queueFor],
  );
  const progressFor = useCallback<GridSpeech["progressFor"]>(
    (sessionId) => playhead.progressFor(sessionId, underIn(sessionId)),
    [playhead, underIn],
  );
  const runRangeFor = useCallback<GridSpeech["runRangeFor"]>(
    (sessionId) => playhead.rangeFor(sessionId, underIn(sessionId)),
    [playhead, underIn],
  );
  const unitDurationsFor = useCallback<GridSpeech["unitDurationsFor"]>(
    (sessionId) => playhead.durationsFor(underIn(sessionId)),
    [playhead, underIn],
  );

  const runReadings = useMemo<RunReadings>(() => {
    const spokenIn = playhead.runUtteranceIn;
    return {
      progressFor: (key) => playhead.progressFor(key, spokenIn(key)),
      runRangeFor: (key) => playhead.rangeFor(key, spokenIn(key)),
      unitDurationsFor: (key) => playhead.durationsFor(spokenIn(key)),
      unitsFor: (key) => {
        const id = spokenIn(key);
        return id === null ? NO_UNITS : runUnitsOf(id);
      },
    };
  }, [playhead, runUnitsOf]);

  return {
    handOver: playhead.handOver,
    progressFor,
    runReadings,
    runRangeFor,
    subscribeProgress: playhead.subscribe,
    unitDurationsFor,
  };
}

/**
 * A cell's progress in the units the cell shows: the run may speak another
 * split of the answer (`runUnit.ts`). Null as well while no shown unit is
 * surely the one spoken.
 */
export function useProgressIn(
  unitsFor: GridSpeech["unitsFor"],
  progressFor: GridSpeech["progressFor"],
  runUnitsFor: GridSpeech["unitsFor"],
): GridSpeech["progressFor"] {
  // A store snapshot: one object for as long as the playhead's own stands.
  const last = useRef<{ from: SpeechProgress; to: SpeechProgress } | null>(null);
  return useCallback(
    (sessionId) => {
      const progress = progressFor(sessionId);
      if (!progress) return null;
      const unitIndex = unitInSplit(unitsFor(sessionId), runUnitsFor(sessionId), progress.unitIndex);
      if (unitIndex === null) return null;
      if (unitIndex === progress.unitIndex) return progress;
      if (last.current?.from !== progress || last.current.to.unitIndex !== unitIndex) {
        last.current = { from: progress, to: { ...progress, unitIndex } };
      }
      return last.current.to;
    },
    [progressFor, runUnitsFor, unitsFor],
  );
}
