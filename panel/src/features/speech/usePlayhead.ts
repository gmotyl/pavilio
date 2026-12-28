/**
 * The speech host's side of the playhead store (`playhead.ts`): mirrors the
 * player's readings in, and hands them out per cell.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { createPlayhead, type Playhead } from "./playhead";
import { NO_UNITS, type Preparations } from "./preparations";
import type { RunReadings } from "./speechHostTypes";
import type { GridSpeech } from "./types";
import type { SpeechPlayer } from "./useSpeechPlayer";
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
