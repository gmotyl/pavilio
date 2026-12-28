/**
 * The playhead: an EXTERNAL STORE for the readings that move on the clock.
 *
 * The player's `progress` moves on every `timeupdate` — roughly 4 Hz. As a
 * field on the speech host's value it would change that value's identity at
 * that rate, and since one host serves the whole panel, every cell in the grid
 * would re-render four times a second for the one cell that is speaking. So the
 * moving readings are mirrored in here, and subscribers are told when one
 * moved. A bar whose own snapshot did not change — every cell but the speaking
 * one — is not re-rendered at all.
 *
 * The other half is that nothing else in the host's value may move at that rate
 * either. `useSpeechPlayer` memoizes its value on `progress` and
 * `unitDurations`, so the player OBJECT changes identity on every `timeupdate`,
 * while each of its methods is stable. So the host depends on the methods it
 * uses, never on the player: one callback naming the player would hand the
 * 4 Hz back to every bar in the grid. Both halves are pinned by
 * `useSpeechHost.preload.test.ts` (identity).
 */
import type { UnitRange } from "./runPart";
import type { SpeechProgress } from "./useSpeechPlayer";

/** Shared: a cell whose utterance was not measured has no durations. */
const NO_DURATIONS: ReadonlyMap<number, number> = new Map<number, number>();

/** What the host mirrors in, all of it from one render. */
export interface PlayheadReading {
  readonly progress: SpeechProgress | null;
  readonly unitDurations: ReadonlyMap<number, number>;
  readonly speakingSessionId: string | null;
}

export interface Playhead {
  /**
   * The player is about to be given this utterance. Told during the click,
   * before the player starts: the next reading of a speaking cell is this
   * utterance's, over `range`. Tells no listener, because nothing has moved yet.
   */
  handOver(utteranceId: string, range: UnitRange): void;
  /** Takes the latest reading, then tells every listener. */
  mirror(reading: PlayheadReading): void;
  /** Returns the unsubscribe. */
  subscribe(listener: () => void): () => void;
  /** The utterance the cell's speaking run speaks, whichever answer the cell shows. */
  runUtteranceIn(sessionId: string): string | null;
  /**
   * The playhead of the cell's speaking run — and only while that run is the
   * utterance under the cell's cursor (`underId`). An answer-step moves the
   * cursor without stopping the voice, so the cell can show B while A is still
   * at unit 2; A's index means nothing for B's units, and the readers
   * that draw the cell (the eye's label, the answer pane) draw B. The player draws
   * the run: it passes {@link runUtteranceIn} instead.
   */
  progressFor(sessionId: string, underId: string | null): SpeechProgress | null;
  /**
   * The units the cell's speaking run speaks, read on the same terms as
   * {@link progressFor}; the same object for as long as that run goes.
   */
  rangeFor(sessionId: string, underId: string | null): UnitRange | null;
  /**
   * The measurements a scrubber drawing `underId` may use: only the ones taken
   * FROM that utterance, or the two disagree about what unit `n` is.
   *
   * A stable snapshot for `useSyncExternalStore`: the shared empty map, or the
   * map the player published — never a fresh one.
   */
  durationsFor(underId: string | null): ReadonlyMap<number, number>;
}

export function createPlayhead(): Playhead {
  const listeners = new Set<() => void>();
  let progress: SpeechProgress | null = null;
  let durations = NO_DURATIONS;
  let speakingSessionId: string | null = null;
  /**
   * The utterance the player was last handed, whether or not its run still
   * goes. Not the store's current run, which is gone the moment it ends: the
   * measurements outlive the run.
   */
  let handedId: string | null = null;
  let handedRange: UnitRange | null = null;
  /**
   * The UTTERANCE the durations were measured for — never merely the cell. A
   * duration map is keyed by unit INDEX, and unit 0 of the answer that just
   * finished and unit 0 of the one that just arrived are both `0`. Keyed by
   * cell, a never-played answer inherited the finished one's timings and its
   * first segment rendered as already spoken.
   *
   * Kept when the run ends: the measurements outlive it, and a scrubber that
   * fell back to character estimates the instant the audio stopped would throw
   * away everything it had just learned.
   *
   * The id handed over is written eagerly, during the click. What keeps it honest
   * beside the map is the player: a play for a different utterance or cell
   * drops `unitDurations` SYNCHRONOUSLY, in the same call and so the same React
   * batch, and no reading ever pairs the new id with the old seconds.
   * `useSpeechHost.preload.test.ts` pins that across a live barge-in.
   */
  let measuredId: string | null = null;
  /** The range handed over with {@link measuredId}, kept in step with the progress it frames. */
  let measuredRange: UnitRange | null = null;

  /** Whether the cell's speaking run is of `underId`, the utterance the cell shows. */
  const isRunOf = (sessionId: string, underId: string | null): boolean =>
    speakingSessionId === sessionId && (underId === null || underId === measuredId);

  return {
    handOver(utteranceId, range) {
      handedId = utteranceId;
      handedRange = range;
    },

    mirror(reading) {
      progress = reading.progress;
      durations = reading.unitDurations;
      speakingSessionId = reading.speakingSessionId;
      if (speakingSessionId) {
        measuredId = handedId;
        measuredRange = handedRange;
      }
      for (const listener of listeners) listener();
    },

    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    runUtteranceIn: (sessionId) => (speakingSessionId === sessionId ? measuredId : null),

    progressFor(sessionId, underId) {
      return isRunOf(sessionId, underId) ? progress : null;
    },

    rangeFor(sessionId, underId) {
      return isRunOf(sessionId, underId) ? measuredRange : null;
    },

    durationsFor(underId) {
      if (underId === null || underId !== measuredId) return NO_DURATIONS;
      return durations;
    },
  };
}
