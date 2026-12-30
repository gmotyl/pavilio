/**
 * The player: one `<audio>` element, a one-unit object-URL lookahead over a
 * cascade that warms the rest of the run, and barge-in by index reset.
 *
 * One element for the whole player, not one per unit and not one per cell: only
 * one thing is ever speaking, so barge-in is an index reset rather than a
 * negotiation between elements. The next unit's object URL exists *before* the
 * current unit's `ended` fires, so the swap is a local assignment with no
 * network round-trip — motyl's rule, carried over.
 *
 * A pause holds the *element*, not the run: nothing is torn down, no URL is
 * revoked, and the ladder simply stops advancing until `resume`, which
 * re-issues `play()` on the source the element is still holding — so it
 * continues rather than restarting the unit.
 *
 * Nothing here is language-aware and nothing here prepares text: it plays the
 * units it is handed, in order, with the voice the user picked.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { preferences } from "../../preferences/declarations";
import { subscribePreference } from "../../preferences/store";
import { projectOfDocKey } from "./docKey";
import { rateFor } from "./rate";
import { toSpeechBlob } from "./synth";
import { outlivesVoice, unitAudio } from "./unitAudio";
import type { UnitRange } from "./runPart";
import type { SpeechUnit } from "./types";

/**
 * Consecutive unit failures that stop the run. Consecutive is the point: a
 * flaky socket that drops one unit in five should not silence the answer, but a
 * synthesizer that is simply down should not be hammered unit after unit.
 * Motyl's rule.
 *
 * It is a ceiling, not the only guard: an utterance of one or two units runs
 * out of units before it can reach three failures, so `play` also reports a run
 * that ends having played nothing at all.
 */
export const MAX_CONSECUTIVE_UNIT_FAILURES = 3;

export type SpeechFailureKind =
  /** The browser refused `play()` — nothing has been unlocked by a gesture. */
  | "refused"
  /**
   * Synthesis let the run down: {@link MAX_CONSECUTIVE_UNIT_FAILURES} units in
   * a row failed, or the run ended having played no unit at all. The error's
   * `playedUnits` tells the two apart.
   */
  | "synthesis";

/**
 * A playback failure worth telling the user about. Both kinds are surfaced by
 * `useSpeechHost`'s `onError`, never swallowed: a refusal is what the green
 * `ready` pip falls back to, and a synthesis stop is what its toast reports. A
 * handler that silently ignores a kind swallows it twice over — the `console.error`
 * below is a fallback for a *missing* handler, not for a handler that returns.
 */
export class SpeechPlaybackError extends Error {
  readonly kind: SpeechFailureKind;
  readonly sessionId: string;
  /** Declared here rather than passed to `super`: the tsconfig lib is ES2020. */
  readonly cause: unknown;
  /**
   * How many units of this run actually reached the listener before it failed.
   * Zero means the user heard **nothing at all** — a different ending from a
   * run that spoke half an answer and then gave up. The host no longer branches
   * on it — a failed run never marks its answer `heard`, so both endings
   * leave the cell `ready` alike — but it is the only thing that tells the two
   * failures apart from outside the run, which is why it is still carried.
   */
  readonly playedUnits: number;

  constructor(
    kind: SpeechFailureKind,
    sessionId: string,
    message: string,
    cause?: unknown,
    playedUnits = 0,
  ) {
    super(message);
    this.name = "SpeechPlaybackError";
    this.kind = kind;
    this.sessionId = sessionId;
    this.cause = cause;
    this.playedUnits = playedUnits;
  }
}

/**
 * Where the run is, expressed the only way a run of many MP3s can express it:
 * which unit is in the element, and how far into that one unit playback has
 * got. There is no single timeline to report a position on — a response is
 * synthesized unit by unit, and the total length is unknown until the last of
 * them has been synthesized, which is exactly the up-front cost that speaking
 * sentence units one at a time exists to avoid paying.
 */
export interface SpeechProgress {
  /** Index into the units handed to `play`, whichever range of them the run speaks. */
  unitIndex: number;
  /** Seconds into that unit. */
  unitTime: number;
  /** That unit's real length, once its audio has reported one. */
  unitDuration: number | null;
}

/** Shared, so a player that never learns a duration allocates no map. */
const NO_UNIT_DURATIONS: ReadonlyMap<number, number> = new Map<number, number>();

/**
 * Whether two slices are the same utterance's units. Text and language, not
 * identity: the host rebuilds the array on a re-prepare, and what the
 * durations below are measurements OF is the audio, which is synthesized from
 * the text in the unit's language.
 */
function sameUnits(left: readonly SpeechUnit[] | undefined, right: readonly SpeechUnit[]): boolean {
  return sameTexts(left, right) && left.every((unit, index) => unit.lang === right[index].lang);
}

/** Whether two slices say the same, in whatever language: all a cached page unit goes by. */
function sameTexts(
  left: readonly SpeechUnit[] | undefined,
  right: readonly SpeechUnit[],
): left is readonly SpeechUnit[] {
  if (!left || left.length !== right.length) return false;
  return left.every((unit, index) => unit.text === right[index].text);
}

export interface SpeechPlayerOptions {
  /**
   * Where failures go. Optional, but a missing handler is not a licence to be
   * silent — the player logs instead.
   */
  onError?: (error: SpeechPlaybackError) => void;
  /**
   * The voice a session's run speaks with. The player knows nothing of
   * projects: the host hands this in, and warms and preloads with the same
   * one, because the synthesis cache keys on voice + text.
   */
  voiceFor: (sessionId: string) => string;
  /**
   * The project a non-page key (a terminal session) belongs to, or null. Page
   * keys resolve through `docKey` here; a session needs the terminal's list,
   * which speech must not import, so the host hands the lookup in. Absent or
   * null means no project, so 1.0.
   */
  projectFor?: (sessionId: string) => string | null | undefined;
}

export interface SpeechPlayer {
  speakingSessionId: string | null;
  /**
   * The session whose run the user is holding paused, or `null`. A paused run
   * is still the speaking run — {@link SpeechPlayer.speakingSessionId} keeps
   * naming it — because a pause suspends the element rather than ending the
   * ladder. The control reads this one first: paused outranks speaking, so a
   * held run can never present as playing.
   */
  pausedSessionId: string | null;
  /**
   * Whether the run is blocked waiting for a unit to synthesize. One flag for
   * both occasions, because there is only one place playback ever waits: the
   * first unit of a run, and an underrun part-way through a response. It is
   * the "blocked on synthesis" red, so it is never left set on a run that has
   * given up — a red control always means more is still coming.
   */
  waitingForSynthesis: boolean;
  /**
   * Where the run is: which unit, and how far into it. Null when nothing is
   * running — a run that has ended reports no position, the way a stopped one
   * does. A PAUSED run keeps reporting, because it is still the run the user
   * is on, and a stalled one reports the unit it is blocked on.
   */
  progress: SpeechProgress | null;
  /**
   * Real durations of the units of the run in hand, by index — absent until a
   * unit's audio has actually loaded and said so. This is what lets a segmented
   * scrubber correct a segment's width from `SpeechUnit.chars` to the truth,
   * one unit at a time, rather than lying and then jumping.
   *
   * Kept across a stop and across seeks within the same utterance: the
   * measurements belong to the audio, not to one run of it. A different
   * utterance — or the same one in a different cell or voice — starts over,
   * except for the units {@link outlivesVoice} names.
   */
  unitDurations: ReadonlyMap<number, number>;
  /**
   * Starts the run at a unit. The unit is synthesized first when it is cold,
   * which the run reports as {@link SpeechPlayer.waitingForSynthesis} — the
   * existing "blocked on synthesis" red, never a new state.
   *
   * The units are the ones the session last played: the player remembers the
   * most recent slice per session, so this is a no-op for a cell that has never
   * spoken in this tab.
   *
   * No production caller: a segment click goes through the host's
   * `onJumpToUnit` instead, for the two reasons that method's own comment
   * gives. Kept as the player-level primitive those tests measure against.
   */
  jumpToUnit(sessionId: string, unitIndex: number): void;
  /**
   * The unit of `sessionId`'s run to start again for the voice in effect now,
   * or null where that would change nothing heard: the session's voice is
   * still the one the run started in, or the unit's audio plays the same
   * whatever the voice ({@link outlivesVoice}: a page unit in hand), or the
   * session has no run. The unit is the one the player is on as of this call,
   * which {@link SpeechPlayer.progress} tells a render later.
   */
  voiceRestartUnit(sessionId: string): number | null;
  /** Moves inside the unit being spoken. Re-synthesizes nothing. */
  seekWithinUnit(seconds: number): void;
  /**
   * Moves back `seconds`, underflowing into earlier units — which is what makes
   * the unit boundary invisible for the one gesture that crosses it most. From
   * inside the run's first unit it rewinds to zero and no further.
   */
  seekBackward(seconds: number): void;
  /**
   * Plays `units` from `fromUnit` to the end of `range` — of all of them when it
   * is left out. Nothing outside the range is played or synthesized.
   *
   * Resolves when the playback is over, whatever ended it. A
   * {@link SpeechPlayer.seekBackward} or {@link SpeechPlayer.jumpToUnit} that
   * restarts it does not end it: the promise then waits for the restarted one.
   */
  play(
    sessionId: string,
    units: readonly SpeechUnit[],
    fromUnit?: number,
    range?: UnitRange,
  ): Promise<void>;
  /**
   * Holds the current run: the element pauses where it is and the ladder stops
   * advancing, but nothing is torn down and no URL is revoked. Legal while the
   * run is blocked on synthesis too — the unit that then arrives is loaded and
   * left silent until {@link SpeechPlayer.resume}.
   */
  pause(): void;
  /** Lets a paused run go on from exactly where it was suspended. */
  resume(): void;
  stop(): void;
  unlock(): void;
  /**
   * Whether {@link SpeechPlayer.unlock} has run — i.e. whether a user gesture
   * has reached the element — and *not* whether playback is permitted. The
   * browser may refuse a `play()` regardless, and the player never clears this
   * flag when it does. So the green `ready` fallback must key off a
   * `kind: "refused"` {@link SpeechPlaybackError}, never off this being `true`.
   */
  readonly unlocked: boolean;
}

/**
 * One `play()` call's lifetime. `active` is the barge-in flag: a stop or a
 * newer `play` clears it, and every await in the run rechecks it, so an
 * abandoned run cannot advance the element or leak a URL it was still building.
 */
interface PlaybackRun {
  readonly sessionId: string;
  /** The voice the run resolved at its start, and loads every unit in. */
  readonly voice: string;
  /** The host's session-to-project lookup, as of the run's start. */
  readonly projectFor: SpeechPlayerOptions["projectFor"];
  active: boolean;
  /**
   * Whether the user is holding this run. Distinct from `active`: a paused run
   * is still very much alive — it keeps its URLs, its element and its place in
   * the ladder — it simply makes no sound and does not advance.
   */
  paused: boolean;
  /** Object URLs built for this run and not yet revoked. */
  readonly urls: Set<string>;
  /**
   * Carried by the cascade's requests and aborted with the run, so a torn-down
   * or barged-in run calls off the remainder it queued with anytts. Only this
   * run's own claim: a host preload of the same unit keeps the flight alive.
   */
  readonly cascade: AbortController;
  /** Set while a unit is playing; unblocks that wait on barge-in. */
  abandonUnit: (() => void) | null;
  /**
   * What `resume` must do to the unit the element is currently holding. Two
   * shapes, one hook: re-issue `play()` on the element — which continues from
   * the retained `currentTime`, because `src` was never touched — or, when the
   * unit reached its end under the pause, release the ladder to advance. Null
   * between units, where a resume has nothing to do but let the loop run on.
   */
  resumeUnit: (() => void) | null;
  /**
   * The playback a seek or a jump replaced this one with. The caller of `play`
   * was not told of it, so its promise must not settle before this one does:
   * the host would take the settling for the answer's natural end.
   */
  restarted: Promise<void> | undefined;
}

/** A unit's load never rejects, so the ladder can run ahead without a catch. */
type LoadedUnit =
  | { readonly index: number; readonly url: string }
  | { readonly index: number; readonly error: unknown };

/** Marks the browser refusing to start playback, as opposed to a unit failing. */
class PlaybackRefusedError extends Error {
  readonly cause: unknown;

  constructor(cause: unknown) {
    super("the browser refused to start playback");
    this.name = "PlaybackRefusedError";
    this.cause = cause;
  }
}

function isPromiseLike(value: unknown): value is Promise<unknown> {
  return typeof (value as Promise<unknown> | undefined)?.then === "function";
}

function releaseUrl(run: PlaybackRun, url: string): void {
  if (run.urls.delete(url)) URL.revokeObjectURL(url);
}

/** Ends a run: no further advance, and every URL it still holds is revoked. */
function teardownRun(run: PlaybackRun): void {
  run.active = false;
  run.cascade.abort();
  run.abandonUnit?.();
  for (const url of run.urls) URL.revokeObjectURL(url);
  run.urls.clear();
}

/**
 * Puts the key's project rate on the element, pitch preserved. A key with no
 * project (a page outside projects, a session the tab cannot place) plays at
 * 1.0. Assigning `src` resets `playbackRate`, so this runs after every swap.
 */
function applyRate(
  element: HTMLAudioElement,
  key: string,
  projectFor: SpeechPlayerOptions["projectFor"],
): void {
  element.playbackRate = rateFor(projectOfDocKey(key) ?? projectFor?.(key) ?? null);
  element.preservesPitch = true;
}

function resetElement(element: HTMLAudioElement): void {
  element.pause();
  element.removeAttribute("src");
}

/**
 * Whether the element is holding the unit the transport says it is on.
 *
 * False for the whole window a cold `play()` opens: {@link resetElement} removes
 * the `src` attribute, which — unlike *assigning* `src` — runs no load
 * algorithm, so the element keeps the `currentTime` of the unit that was just
 * torn down while `unitIndexRef` already names the unit being waited on. That
 * window is the red stall, and it is the one moment the element's clock belongs
 * to a different unit than the one the transport is reporting.
 */
function hasLoadedUnit(element: HTMLAudioElement): boolean {
  return element.getAttribute("src") !== null;
}

/**
 * Synthesizes one unit — a page's through its audio cache, see `unitAudio` —
 * and wraps it in an object URL. Failures resolve as
 * `{ error }` rather than rejecting, so the caller decides between skipping the
 * unit and stopping the run, and a lookahead started for a run that is
 * afterwards abandoned cannot become an unhandled rejection.
 */
async function loadUnit(
  run: PlaybackRun,
  units: readonly SpeechUnit[],
  index: number,
  voice: string,
): Promise<LoadedUnit> {
  try {
    // The voice is always explicit: an omitted one would be whatever the
    // seam defaults to, not the voice this run resolved at its start.
    //
    // The run's signal, as the cascade carries it: a stopped or barged-in run
    // stops waiting on a unit's cache fetch instead of hanging the ladder.
    const buffer = await unitAudio(run.sessionId, units[index], {
      voice,
      lang: units[index].lang,
      signal: run.cascade.signal,
    });
    // `toSpeechBlob` copies the cached buffer. Wrapping it by hand would hand
    // the same ArrayBuffer out twice and detach it on the second playback.
    const url = URL.createObjectURL(toSpeechBlob(buffer));

    if (!run.active) {
      // Barged in while this was in flight: revoke now, since nothing will
      // ever play it and the run's URL set is already drained.
      URL.revokeObjectURL(url);
      return { index, error: new Error("playback was abandoned") };
    }

    run.urls.add(url);
    return { index, url };
  } catch (error) {
    return { index, error };
  }
}

/**
 * Warms the synthesis cache for `[from, end)` on anytts' top tier, `run`: the
 * library's scheduler bounds how many are in flight and hands each freed slot to
 * the run before any warm or preload gets it.
 *
 * Every unit is asked for, including one the host already queued as a warm or
 * preload: the request on `run` is what promotes that queued job, so skipping it
 * as "already on its way" would leave it behind every other preload. The
 * library dedupes onto the one flight, so it costs no second connection.
 *
 * `synthesizeSpeech` rather than `prefetchSpeech`, for the signal: the run's
 * own, aborted when the run is torn down, so a run that lost the element stops
 * synthesizing what nobody will play. The failure is swallowed exactly as
 * `prefetchSpeech` swallows it.
 *
 * Fire-and-forget as a whole: nothing awaits this, which is what keeps a stalled
 * unit far ahead of playback from touching the audio the listener is on.
 */
function cascadeWarm(
  run: PlaybackRun,
  units: readonly SpeechUnit[],
  from: number,
  end: number,
  voice: string,
): void {
  const { signal } = run.cascade;
  for (let index = from; index < end; index += 1) {
    // A page's units through its audio cache (`unitAudio`): one on disk is
    // fetched rather than synthesized, and the ladder then finds it in hand.
    unitAudio(run.sessionId, units[index], { voice, lang: units[index].lang, tier: "run", signal }).catch(() => {
      // Best-effort: the unit is synthesized for real when the ladder reaches
      // it, and that is where a failure gets reported.
    });
  }
}

/**
 * Plays one already-built URL and resolves when it ends. Rejects with
 * {@link PlaybackRefusedError} when the browser declines the start — a
 * per-element permission problem that will hit every unit, so the run stops —
 * and with a plain error when the element fails on this one unit, which is
 * treated like a failed synthesis and skipped.
 */
function playUnit(
  element: HTMLAudioElement,
  url: string,
  run: PlaybackRun,
  startAt = 0,
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    let settled = false;

    const settle = (finish: () => void): void => {
      if (settled) return;
      settled = true;
      element.removeEventListener("ended", onEnded);
      element.removeEventListener("error", onFailed);
      run.abandonUnit = null;
      run.resumeUnit = null;
      finish();
    };

    const onEnded = (): void => {
      if (run.paused) {
        // The unit ran out under a pause. Resolving now would start the next
        // one speaking while the user is holding the run, so the ladder waits
        // for the resume instead.
        run.resumeUnit = () => settle(resolve);
        return;
      }
      settle(resolve);
    };
    const onFailed = (): void =>
      settle(() => reject(new Error(`the audio element could not play ${url}`)));

    element.addEventListener("ended", onEnded);
    element.addEventListener("error", onFailed);
    // Barge-in must not leave this pending forever: it resolves, and the run
    // loop's staleness check then abandons the run instead of advancing it.
    run.abandonUnit = () => settle(resolve);

    element.src = url;
    applyRate(element, run.sessionId, run.projectFor);
    // Assigning `src` rewinds the element, so a seek that landed part-way into
    // this unit has to be re-applied after it — and before `play()`, or the
    // first fraction of a second of the wrong part of the unit is audible.
    if (startAt > 0) element.currentTime = startAt;

    const start = (): void => {
      let started: unknown;
      try {
        started = element.play();
      } catch (cause) {
        settle(() => reject(new PlaybackRefusedError(cause)));
        return;
      }
      if (isPromiseLike(started)) {
        started.catch((cause: unknown) => settle(() => reject(new PlaybackRefusedError(cause))));
      }
    };

    // Re-issuing `play()` is also what a resume from mid-unit needs, and it
    // continues rather than restarts: `src` is assigned once, above, so the
    // element keeps the position it was paused at. Registering it here is what
    // lets `resume` stay ignorant of which of the two cases it is in — and
    // keeps a refused resume on the same reporting path as a refused start.
    run.resumeUnit = start;

    // The pause may have landed while this unit was still synthesizing. It is
    // loaded into the element, but nothing may make a sound until the resume.
    if (run.paused) return;
    start();
  });
}

export function useSpeechPlayer(options: SpeechPlayerOptions): SpeechPlayer {
  const [speakingSessionId, setSpeakingSessionId] = useState<string | null>(null);
  const [pausedSessionId, setPausedSessionId] = useState<string | null>(null);
  const [waitingForSynthesis, setWaitingForSynthesis] = useState(false);
  const [unlocked, setUnlocked] = useState(false);
  const [progress, setProgress] = useState<SpeechProgress | null>(null);
  const [unitDurations, setUnitDurations] =
    useState<ReadonlyMap<number, number>>(NO_UNIT_DURATIONS);
  /**
   * Mirrors {@link unlocked} for `unlock` itself, which has to know whether the
   * gesture has already been spent *synchronously* — two clicks in one tick
   * would both see the stale state value and both reach the element.
   */
  const unlockedRef = useRef(false);
  /**
   * The three below are mirrors of state the *callbacks* have to read
   * synchronously. A seek computes its landing unit from the durations and the
   * position at the moment the key is pressed — a render behind is a seek into
   * the wrong unit — and the element's own listeners fire outside React's
   * render cycle entirely.
   */
  const progressRef = useRef<SpeechProgress | null>(null);
  const durationsRef = useRef<ReadonlyMap<number, number>>(NO_UNIT_DURATIONS);
  /** The unit in the element right now, or null when nothing is running. */
  const unitIndexRef = useRef<number | null>(null);
  /**
   * What each session last played, units and range, so {@link SpeechPlayer.jumpToUnit}
   * and a backward seek can restart a run without being handed the units again
   * — the transport surfaces that call them know a cell and an index, not an
   * utterance. Bounded by the cells that have spoken in this tab.
   */
  const playedRef = useRef(new Map<string, { units: readonly SpeechUnit[]; range: UnitRange }>());
  /** Which session, and in which voice, the durations map was measured for. */
  const measuredRef = useRef<{ sessionId: string; voice: string } | null>(null);
  const elementRef = useRef<HTMLAudioElement | null>(null);
  const runRef = useRef<PlaybackRun | null>(null);
  const onErrorRef = useRef<SpeechPlayerOptions["onError"]>(undefined);

  const projectForRef = useRef(options.projectFor);
  useEffect(() => {
    projectForRef.current = options.projectFor;
  }, [options.projectFor]);

  // A rate change reaches the unit already playing: `playbackRate` only, with
  // no restart and no synthesis call.
  useEffect(
    () =>
      subscribePreference(preferences.speechRateByProject, undefined, () => {
        const run = runRef.current;
        if (run && elementRef.current) applyRate(elementRef.current, run.sessionId, run.projectFor);
      }),
    [],
  );

  useEffect(() => {
    onErrorRef.current = options.onError;
  }, [options.onError]);
  /**
   * `voiceFor`, mirrored like `onError`: `play` reads it when a run starts, and
   * `play`'s identity must not follow the host's callback.
   */
  const voiceForRef = useRef(options.voiceFor);
  useEffect(() => {
    voiceForRef.current = options.voiceFor;
  }, [options.voiceFor]);

  /** Publishes a position, skipping the render when nothing actually moved. */
  const publishProgress = useCallback((next: SpeechProgress | null): void => {
    const previous = progressRef.current;
    if (
      previous === next ||
      (previous !== null &&
        next !== null &&
        previous.unitIndex === next.unitIndex &&
        previous.unitTime === next.unitTime &&
        previous.unitDuration === next.unitDuration)
    ) {
      return;
    }
    progressRef.current = next;
    setProgress(next);
  }, []);

  /** The unit now in the element, at `unitTime`, with whatever length is known. */
  const publishUnit = useCallback(
    (unitIndex: number, unitTime: number): void => {
      unitIndexRef.current = unitIndex;
      publishProgress({
        unitIndex,
        unitTime,
        unitDuration: durationsRef.current.get(unitIndex) ?? null,
      });
    },
    [publishProgress],
  );

  /**
   * The element knows how long the unit it loaded is. Recorded per index, which
   * is the only place a real duration can ever come from: nothing else in the
   * pipeline measures audio.
   */
  const noteDuration = useCallback((): void => {
    const element = elementRef.current;
    const unitIndex = unitIndexRef.current;
    if (!element || unitIndex === null) return;

    const seconds = element.duration;
    if (!Number.isFinite(seconds) || seconds <= 0) return;
    if (durationsRef.current.get(unitIndex) === seconds) return;

    const next = new Map(durationsRef.current);
    next.set(unitIndex, seconds);
    durationsRef.current = next;
    setUnitDurations(next);

    const current = progressRef.current;
    if (current && current.unitIndex === unitIndex) {
      publishProgress({ ...current, unitDuration: seconds });
    }
  }, [publishProgress]);

  /** The element's own clock, which is the only honest source for a position. */
  const noteTime = useCallback((): void => {
    const element = elementRef.current;
    const unitIndex = unitIndexRef.current;
    if (!element || unitIndex === null) return;
    publishUnit(unitIndex, element.currentTime);
  }, [publishUnit]);

  const ensureElement = useCallback((): HTMLAudioElement => {
    if (!elementRef.current) {
      // Never attached to the document: it has no controls and nothing to lay
      // out, and the cell header is the whole UI for it.
      const element = document.createElement("audio");
      element.preload = "auto";
      // Bound once, to the one element the whole player drives, rather than per
      // unit: the listeners read the unit index off a ref, so a swap costs
      // nothing and cannot leave a listener behind on a source that is gone.
      element.addEventListener("timeupdate", noteTime);
      element.addEventListener("loadedmetadata", noteDuration);
      element.addEventListener("durationchange", noteDuration);
      elementRef.current = element;
    }
    return elementRef.current;
  }, [noteDuration, noteTime]);

  const stop = useCallback((): void => {
    const run = runRef.current;
    if (run) {
      teardownRun(run);
      runRef.current = null;
    }
    if (elementRef.current) resetElement(elementRef.current);
    setSpeakingSessionId(null);
    setPausedSessionId(null);
    // No run, no position. The durations are NOT cleared with it: they belong
    // to the utterance, so a bar drawn over a finished run keeps its corrected
    // widths, and a seek that restarts the run keeps its measurements.
    unitIndexRef.current = null;
    publishProgress(null);
    // A run that is over is not waiting for anything. Red means more is still
    // coming, so a torn-down run must never be left wearing it.
    setWaitingForSynthesis(false);
  }, [publishProgress]);

  const pause = useCallback((): void => {
    const run = runRef.current;
    if (!run || !run.active || run.paused) return;

    run.paused = true;
    elementRef.current?.pause();
    setPausedSessionId(run.sessionId);
  }, []);

  const resume = useCallback((): void => {
    const run = runRef.current;
    if (!run || !run.active || !run.paused) return;

    run.paused = false;
    setPausedSessionId(null);
    // Whatever the element is holding, this is how it goes on: a `play()` that
    // continues from the retained position, or the release of a unit that ended
    // under the pause. Deliberately NOT `play(sessionId, units, fromUnit)` —
    // that tears the run down and starts the unit again from its first word.
    run.resumeUnit?.();
  }, []);

  const report = useCallback(
    (
      run: PlaybackRun,
      kind: SpeechFailureKind,
      message: string,
      cause: unknown,
      playedUnits: number,
    ): void => {
      const error = new SpeechPlaybackError(kind, run.sessionId, message, cause, playedUnits);
      const handler = onErrorRef.current;
      if (handler) handler(error);
      // A missing handler still must not swallow it.
      else console.error("[speech]", error);
    },
    [],
  );

  const play = useCallback(
    /**
     * `startAt` is internal and deliberately absent from {@link SpeechPlayer}:
     * it is how a backward seek lands part-way into the unit it underflowed
     * into. Everything outside starts a unit at its beginning.
     */
    async (
      sessionId: string,
      units: readonly SpeechUnit[],
      fromUnit = 0,
      range: UnitRange = { from: 0, to: units.length },
      startAt = 0,
    ): Promise<void> => {
      const element = ensureElement();
      // Barge-in: an explicit play outranks whatever is speaking, mid-unit.
      stop();
      if (range.from >= range.to) return;

      const start = Math.min(Math.max(Math.trunc(fromUnit), range.from), range.to - 1);
      // Remembered so a later jump or seek can restart this run from a unit
      // index alone — the bar and the media keys know a cell, not an utterance.
      const remembered = playedRef.current.get(sessionId)?.units;
      const sameUtterance = sameUnits(remembered, units);
      playedRef.current.set(sessionId, { units, range });
      // The session's voice — its project's own, else the default — resolved
      // once, when the run starts. The cache keys on voice + text, so this has
      // to be the voice the host warmed and preloaded with.
      const voice = voiceForRef.current(sessionId);
      // Durations are measurements of THIS utterance's audio: a new utterance,
      // or the same one in another cell or voice, starts measuring again. A
      // jump, a replay and a seek all keep them, which is what stops the
      // scrubber losing its corrected widths every time the user touches it.
      // In another voice or language, a page's cached units keep theirs: the
      // same audio plays.
      const measured = measuredRef.current;
      const sameRun = sameTexts(remembered, units) && measured?.sessionId === sessionId;
      if (!sameRun || !sameUtterance || measured.voice !== voice) {
        measuredRef.current = { sessionId, voice };
        const known = durationsRef.current;
        const kept = new Map(
          [...known].filter(([index]) => sameRun && outlivesVoice(sessionId, units[index])),
        );
        if (kept.size < known.size) {
          durationsRef.current = kept.size > 0 ? kept : NO_UNIT_DURATIONS;
          setUnitDurations(durationsRef.current);
        }
      }
      // A seek's landing point goes by the unit's length. With that one dropped,
      // the audio is new, and the unit's start is the only honest place.
      const landAt = durationsRef.current.has(start) ? startAt : 0;
      publishUnit(start, landAt);
      const run: PlaybackRun = {
        sessionId,
        voice,
        projectFor: projectForRef.current,
        active: true,
        paused: false,
        urls: new Set<string>(),
        cascade: new AbortController(),
        abandonUnit: null,
        resumeUnit: null,
        restarted: undefined,
      };
      runRef.current = run;
      setSpeakingSessionId(sessionId);

      const isStale = (): boolean => !run.active || runRef.current !== run;
      /**
       * Whether the cascade has been kicked. Once per run: it warms all the way
       * to the last unit of the range, so a second one would have nothing left
       * to reach.
       */
      let cascaded = false;
      /**
       * Kicked off the *promise* of the unit after unit 0, never from the run
       * loop — the loop does not come back round until the unit now playing has
       * finished, and that wait is the whole bug. Unit 0 is deliberately tiny (a
       * heading, a first sentence), so its playback buys perhaps a second and a
       * half of cover; hanging the remainder off it left every later unit
       * synthesizing barely one step ahead of the voice.
       *
       * Only on a unit actually in hand, and only past unit 0: a failed load
       * carries no index to cascade from. A failure therefore DEFERS the
       * warming by one unit rather than abandoning it — `cascaded` stays
       * false, so the next unit that does land kicks the cascade instead, and
       * one flaky unit does not cost the run its remainder. Three consecutive
       * failures, not one, are what stop a run.
       *
       * The `isStale()` below is what keeps a cascade from starting for a run
       * that is already gone; one that started before the run ended is called
       * off by the run's own signal (`teardownRun`).
       */
      const startCascade = (loaded: LoadedUnit): void => {
        if (cascaded || "error" in loaded || isStale()) return;
        cascaded = true;
        cascadeWarm(run, units, loaded.index + 1, range.to, voice);
      };
      /**
       * Materializes one unit's object URL — that is what makes the swap local
       * — and hangs the cascade off it. Called with the index *after* the one
       * just handled, so it is always the unit that plays next.
       */
      const ladderFrom = (index: number): Promise<LoadedUnit> | null => {
        if (index >= range.to) return null;
        const loading = loadUnit(run, units, index, voice);
        void loading.then(startCascade);
        return loading;
      };

      // Nothing is warmed before the first unit: it is the one the listener is
      // waiting on, so it gets the connection to itself. `loadUnit` directly
      // rather than `ladderFrom`, because unit 0 landing must not kick the
      // cascade — the remainder waits for unit 1, the unit that has to be ready
      // before unit 0's short playback runs out.
      let pending: Promise<LoadedUnit> | null = loadUnit(run, units, start, voice);
      let consecutiveFailures = 0;
      /** Units the listener actually heard. Zero at the end is a failed run. */
      let playedUnits = 0;
      /** Why the last unit was lost, for the report a silent run ends with. */
      let lastFailure: unknown = null;

      while (pending !== null) {
        // The only place playback ever waits on synthesis, which is why one
        // flag covers both the first unit of the run and a mid-response
        // underrun. A newer run owns the flag the moment this one goes stale,
        // so an abandoned run must not clear it on its way out.
        setWaitingForSynthesis(true);
        const loaded = await pending;
        if (isStale()) return run.restarted;
        setWaitingForSynthesis(false);

        if ("error" in loaded) {
          consecutiveFailures += 1;
          lastFailure = loaded.error;
          if (consecutiveFailures >= MAX_CONSECUTIVE_UNIT_FAILURES) {
            report(
              run,
              "synthesis",
              `speech stopped after ${consecutiveFailures} units failed to synthesize`,
              loaded.error,
              playedUnits,
            );
            stop();
            return;
          }
          pending = ladderFrom(loaded.index + 1);
          continue;
        }

        // The next unit's URL is built while this one plays, so it exists
        // before `ended` fires, and — once that unit lands — the rest of the run
        // is warmed behind it. Started before the await, never after it: after
        // it, both would wait on this unit's playback.
        pending = ladderFrom(loaded.index + 1);

        // Only the unit the run STARTED on carries the seek: a run that had to
        // skip a failed unit lands on the next one at its beginning.
        const seekTo = loaded.index === start ? landAt : 0;
        publishUnit(loaded.index, seekTo);

        try {
          await playUnit(element, loaded.url, run, seekTo);
          consecutiveFailures = 0;
          playedUnits += 1;
        } catch (cause) {
          if (cause instanceof PlaybackRefusedError) {
            releaseUrl(run, loaded.url);
            report(
              run,
              "refused",
              "the browser refused to start speaking",
              cause.cause,
              playedUnits,
            );
            stop();
            return;
          }
          // The element failed on this unit alone: treat it like a failed
          // synthesis and let the next unit have its turn.
          consecutiveFailures += 1;
          lastFailure = cause;
          if (consecutiveFailures >= MAX_CONSECUTIVE_UNIT_FAILURES) {
            releaseUrl(run, loaded.url);
            report(
              run,
              "synthesis",
              `speech stopped after ${consecutiveFailures} units failed to play`,
              cause,
              playedUnits,
            );
            stop();
            return;
          }
        }

        releaseUrl(run, loaded.url);
        if (isStale()) return run.restarted;
      }

      if (isStale()) return run.restarted;

      // The run reached the end of its units without ever making a sound.
      // {@link MAX_CONSECUTIVE_UNIT_FAILURES} cannot catch this on its own:
      // an utterance of one or two units runs out of units before it runs out
      // of the failures the ladder needs, so the loop simply ends and the run
      // would otherwise look exactly like a finished answer — silence, no
      // toast, and a cell flipped to `heard`. Short answers are the common
      // case, so this weaker condition is what makes a dead click legible.
      if (playedUnits === 0) {
        report(
          run,
          "synthesis",
          `speech produced nothing: all ${range.to - start} units failed`,
          lastFailure,
          0,
        );
      }

      stop();
    },
    [ensureElement, publishUnit, report, stop],
  );

  const jumpToUnit = useCallback(
    (sessionId: string, unitIndex: number): void => {
      const last = playedRef.current.get(sessionId);
      // A cell that has never spoken in this tab has no units to jump inside
      // of. `play` is the only thing that ever learns them, and it is the
      // caller's own path to hearing the cell in the first place.
      if (!last) return;
      // A cold unit makes this run wait on synthesis exactly as the first unit
      // of any run does — so the cell reports `stalled`, the red that already
      // means blocked, until it lands.
      const run = runRef.current;
      const restarted = play(sessionId, last.units, unitIndex, last.range);
      // Another cell's run is over; this cell's goes on from the new unit.
      if (run?.sessionId === sessionId) run.restarted = restarted;
    },
    [play],
  );

  const voiceRestartUnit = useCallback((sessionId: string): number | null => {
    const run = runRef.current;
    const index = unitIndexRef.current;
    const unit = index === null ? undefined : playedRef.current.get(sessionId)?.units[index];
    if (!run?.active || run.sessionId !== sessionId || index === null || unit === undefined) return null;
    const changes = voiceForRef.current(sessionId) !== run.voice && !outlivesVoice(sessionId, unit);
    return changes ? index : null;
  }, []);

  const seekWithinUnit = useCallback(
    (seconds: number): void => {
      const run = runRef.current;
      const element = elementRef.current;
      const unitIndex = unitIndexRef.current;
      if (!run || !run.active || !element || unitIndex === null) return;
      // Nothing loaded: the unit being waited on has no position to move inside
      // of, and `currentTime` is the torn-down unit's. Publishing a position
      // here would be a claim about audio that does not exist yet — one the
      // element discards the moment it loads the unit and starts it at zero.
      if (!hasLoadedUnit(element)) return;

      const duration = durationsRef.current.get(unitIndex);
      const target = Math.max(0, duration === undefined ? seconds : Math.min(seconds, duration));
      // The unit is already in the element, so this is a move and nothing else:
      // no teardown, no new object URL, and no second synthesis of audio the
      // listener is in the middle of.
      element.currentTime = target;
      publishUnit(unitIndex, target);
    },
    [publishUnit],
  );

  const seekBackward = useCallback(
    (seconds: number): void => {
      const run = runRef.current;
      const element = elementRef.current;
      const unitIndex = unitIndexRef.current;
      if (!run || !run.active || !element || unitIndex === null || seconds <= 0) return;
      // Same stall, and the lie is worse here: every branch below is arithmetic
      // that starts from `here`, so a foreign clock does not merely publish a
      // wrong position — it picks the wrong unit to land in.
      if (!hasLoadedUnit(element)) return;

      const here = Number.isFinite(element.currentTime) ? element.currentTime : 0;
      // Wholly inside the unit in hand: a move, not a restart.
      if (here >= seconds) {
        seekWithinUnit(here - seconds);
        return;
      }

      // What is left of the ten seconds belongs to the units before this one.
      let remaining = seconds - here;
      const last = playedRef.current.get(run.sessionId);
      const first = last?.range.from ?? 0;
      let target = unitIndex;
      let startAt = 0;
      while (target > first && remaining > 0) {
        target -= 1;
        const duration = durationsRef.current.get(target);
        if (duration === undefined) {
          // Never measured — it has not been played in this run. Its start is
          // the only position that is honest rather than invented.
          startAt = 0;
          break;
        }
        if (remaining < duration) {
          startAt = duration - remaining;
          break;
        }
        remaining -= duration;
        startAt = 0;
      }

      // Nowhere further back to go: the run rewinds to its own beginning rather
      // than off the front of its range.
      if (target === unitIndex || !last) {
        seekWithinUnit(0);
        return;
      }

      run.restarted = play(run.sessionId, last.units, target, last.range, startAt);
    },
    [play, seekWithinUnit],
  );

  const unlock = useCallback((): void => {
    // Unlocking is a once-per-element act, and doing it twice is not merely
    // redundant — it is destructive. The trick below works by calling `play()`
    // on an element with **no source**, so the call fails and only the gesture
    // is consumed. An element that is already unlocked may be holding a paused
    // unit, and there the same `play()` SUCCEEDS: it audibly restarts the run
    // the user paused, and its deferred `pause()` then lands on whichever
    // source the element holds by that point — the next session's first unit,
    // if a click started one. That pause is silent: no `ended`, no `error`, so
    // the new run hangs forever and the cell never speaks.
    //
    // The sequence is ordinary — pause a cell, switch project, click another
    // cell — and the guard is what keeps the gesture spender from stopping the
    // playback it exists to authorise.
    if (unlockedRef.current) return;
    unlockedRef.current = true;

    const element = ensureElement();
    // Autoplay permission attaches to the element, not to the page: a `play()`
    // the user's own gesture authorises keeps this element playable for the
    // later, programmatic plays. The element has no source yet, so the call
    // itself fails — consuming the gesture is the entire point.
    try {
      const started: unknown = element.play();
      if (isPromiseLike(started)) {
        started.then(() => element.pause()).catch(() => {});
      } else {
        element.pause();
      }
    } catch {
      // Nothing to unlock yet; the gesture has still reached the element.
    }
    setUnlocked(true);
  }, [ensureElement]);

  // Unmount: revoke straight off the refs, with no state update to a hook that
  // is already gone.
  useEffect(
    () => () => {
      if (runRef.current) teardownRun(runRef.current);
      runRef.current = null;
      unitIndexRef.current = null;
      if (elementRef.current) resetElement(elementRef.current);
    },
    [],
  );

  return useMemo(
    () => ({
      speakingSessionId,
      pausedSessionId,
      waitingForSynthesis,
      progress,
      unitDurations,
      play,
      pause,
      resume,
      stop,
      jumpToUnit,
      voiceRestartUnit,
      seekWithinUnit,
      seekBackward,
      unlock,
      unlocked,
    }),
    [
      speakingSessionId,
      pausedSessionId,
      waitingForSynthesis,
      progress,
      unitDurations,
      play,
      pause,
      resume,
      stop,
      jumpToUnit,
      voiceRestartUnit,
      seekWithinUnit,
      seekBackward,
      unlock,
      unlocked,
    ],
  );
}
