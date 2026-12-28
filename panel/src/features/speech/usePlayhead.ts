/**
 * The speech host's side of the playhead store (`playhead.ts`): mirrors the
 * player's readings in, and hands them out per cell.
 */
import { useCallback, useEffect, useState } from "react";
import { createPlayhead, type Playhead } from "./playhead";
import type { GridSpeech } from "./types";
import type { SpeechPlayer } from "./useSpeechPlayer";
import { utteranceUnderCursor } from "./utteranceQueue";

interface PlayheadReadings
  extends Pick<
    GridSpeech,
    "progressFor" | "runRangeFor" | "subscribeProgress" | "unitDurationsFor"
  > {
  handOver: Playhead["handOver"];
}

export function usePlayhead(
  { progress, speakingSessionId, unitDurations }: SpeechPlayer,
  queueFor: GridSpeech["queueFor"],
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

  return {
    handOver: playhead.handOver,
    progressFor,
    runRangeFor,
    subscribeProgress: playhead.subscribe,
    unitDurationsFor,
  };
}
