/**
 * The one place the channel and the player meet.
 *
 * Hosted **once per panel**, never per surface and never per cell: the player
 * owns a single `<audio>` element, so a second host would be a second element
 * and "only one thing speaks" would stop being structural. Its one call site is
 * `SpeechHostProvider`; surfaces read the value from context, so every cell
 * reads the same speech modes and the same state.
 *
 * The coupling stays one-way: `useUtteranceChannel` imports nothing from the
 * player or the synthesis, and neither reaches across to the other. This hook
 * hands the channel what it has to know on every render.
 *
 * Wiring only, and capped at 500 lines by lint. The rules live in the
 * speech-host machine: runs and what counts as heard (`speechHostRun.ts`), the
 * audio prepared ahead of a click (`speechHostSynthesis.ts`), the answers that
 * speak by themselves (`speechHostAutoplay.ts`). The hook builds their events
 * and runs the effects the store (`speechHostStore.ts`) does not run itself.
 */
import { useCallback, useEffect, useInsertionEffect, useMemo, useRef, useState } from "react";
import { preferences } from "../../preferences/declarations";
import { readPreference } from "../../preferences/store";
import { alerts } from "../alerts/store";
import { speechFailureAlert } from "./failureAlert";
import { createPreparations, NO_UNITS, type Preparations } from "./preparations";
import { partRange, type RunPart, type SpeakUtterance } from "./runPart";
import type { AutoplayCell } from "./speechHostAutoplay";
import type { HostView } from "./speechHostMachine";
import { createSpeechHostStore, type HostEffect, type SpeechHostStore } from "./speechHostStore";
import type { SpeechHost, SpeechHostOptions } from "./speechHostTypes";
import type { SpeechUnit, Utterance } from "./types";
import { usePageSpeech } from "./usePageSpeech";
import { usePlayhead, useProgressIn } from "./usePlayhead";
import { useSpeechPlayer, type SpeechPlaybackError } from "./useSpeechPlayer";
import { useSynthesisAhead } from "./useSynthesisAhead";
import { useTransportControls } from "./useTransportControls";
import { useUtteranceChannel } from "./useUtteranceChannel";
import type { VoiceLanguage } from "./voiceLanguage";
import { utteranceUnderCursor } from "./utteranceQueue";

export type { AnswerWaitingPort, PageSpeech, SpeechHost } from "./speechHostTypes";
export type { SpeechHostOptions, SpeechRunEvent } from "./speechHostTypes";

/** Every session counts as open when the panel says nothing about it. */
const ALWAYS_OPEN = (): boolean => true;

export function useSpeechHost({
  onAnswer,
  isSessionOpen = ALWAYS_OPEN,
  onRunChange,
  onPageForgotten,
  voiceFor,
  projectFor,
  languageFor,
  answerWaiting,
  lookedAtSessionId = null,
}: SpeechHostOptions): SpeechHost {
  // The caller's callbacks, mirrored: each is read when it is needed, by the
  // store or by an effect of the machine, and no play, warm or transport press,
  // whose identities the whole grid depends on, may change with the caller's.
  const onRunChangeRef = useRef(onRunChange);
  useEffect(() => {
    onRunChangeRef.current = onRunChange;
  }, [onRunChange]);
  const voiceForRef = useRef(voiceFor);
  useEffect(() => {
    voiceForRef.current = voiceFor;
  }, [voiceFor]);
  const languageForRef = useRef(languageFor);
  /**
   * Times the caller handed in a new port after the first. It may answer for a
   * key it could not place before, whose answer the warming effect left out.
   */
  const [portChanges, setPortChanges] = useState(0);
  useEffect(() => {
    // The mirror starts out as the first port, so that one is not counted.
    if (languageForRef.current === languageFor) return;
    languageForRef.current = languageFor;
    setPortChanges((count) => count + 1);
  }, [languageFor]);
  /** The port, stable: it reads the mirror when asked. */
  const languageForKey = useCallback(
    (sessionId: string): VoiceLanguage | undefined => languageForRef.current(sessionId),
    [],
  );
  /**
   * The channel only asks whether a text prepares to anything, a count it never
   * keeps, so a language not known yet reads as English, the provisional one.
   */
  const languageForChannel = useCallback(
    (sessionId: string): VoiceLanguage => languageForKey(sessionId) ?? "en",
    [languageForKey],
  );
  const answerWaitingRef = useRef(answerWaiting);
  useEffect(() => {
    answerWaitingRef.current = answerWaiting;
  }, [answerWaiting]);
  /** What has been prepared, per utterance: see `preparations.ts`. */
  const [preparations] = useState<Preparations>(createPreparations);
  /**
   * The machine's facts, outside React. State rather than a ref, so a
   * development double mount keeps the one store. It reads the voice and the
   * units when it asks for audio, never one render's values.
   */
  const [store] = useState<SpeechHostStore>(() =>
    createSpeechHostStore({
      voiceFor: (sessionId) => voiceForRef.current(sessionId),
      unitsOf: preparations.unitsOf,
    }),
  );
  /** What React shows of the store's facts; set only when it changed. */
  const [{ lastSpokenSessionId, preparingSessionIds, steppedSessionId, runEnds }, setView] =
    useState<HostView>(() => store.facts().view);
  /**
   * Times the tab came back into view: a socket that stayed OPEN while it was
   * hidden publishes no reconnect frame, so `reconnects` would miss the return.
   */
  const [visibleReturns, setVisibleReturns] = useState(0);
  useEffect(() => {
    const onVisibilityChange = (): void => {
      if (document.visibilityState === "visible") setVisibleReturns((count) => count + 1);
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => document.removeEventListener("visibilitychange", onVisibilityChange);
  }, []);

  const onError = useCallback(
    (error: SpeechPlaybackError): void => {
      store.dispatch({ type: "playbackFailed", sessionId: error.sessionId, kind: error.kind });
      // The browser declining is alert-free: the cell just stays `ready`.
      if (error.kind === "refused") return;

      // The player has already stopped, so an alert is all that tells this
      // silence from the end of the answer. Every other kind must raise one:
      // having a handler at all suppresses the player's `console.error`.
      alerts.error(speechFailureAlert(error));
    },
    [store],
  );

  const player = useSpeechPlayer({ onError, voiceFor, projectFor });
  // Destructured, and depended on **as methods** below, never as `player`: that
  // object changes identity about 4 times a second while anything speaks, and
  // so would every callback naming it. See `playhead.ts`.
  const {
    pausedSessionId,
    play: playUnits,
    // No session to guard on: a seek can only mean the run in the element.
    seekBackward: onSeekBackward,
    speakingSessionId,
    stop: stopPlayback,
    unlock,
    unlocked,
    waitingForSynthesis,
  } = player;
  /** Stable for the life of the host: the channel's catch-up effect holds on to it. */
  const recordAutoplayed = useCallback(
    (sessionId: string, utteranceId: string): void =>
      store.dispatch({ type: "autoplayRecorded", sessionId, utteranceId }),
    [store],
  );

  // The channel never observes playback or synthesis: forgetting one of these
  // readings deletes that state from the grid.
  const channel = useUtteranceChannel({
    speakingSessionId,
    pausedSessionId,
    waitingForSynthesis,
    preparingSessionIds,
    // A catch-up after a reconnect is SHOWN, never spoken: see ADR 0017.
    recordAutoplayed,
    onAnswer,
    languageFor: languageForChannel,
  });
  const {
    autoplaySessionIds,
    dispatchQueue,
    finishUtterance,
    heardFor,
    markHeard,
    queueFor,
    speechModeOf,
    stateFor,
    utteranceFor,
  } = channel;
  // The readings that move at 4 Hz, kept off the value this hook returns: see `playhead.ts`.
  const { handOver, progressFor: runProgressIn, runRangeFor, runReadings, subscribeProgress, unitDurationsFor } =
    usePlayhead(player, queueFor, preparations.runUnitsOf);

  /** Runs one effect of the machine; a playback that settles comes back as an event. */
  const runEffect = (effect: HostEffect): void => {
    switch (effect.type) {
      case "notifyRun":
        // A page's run that ended here is forgotten before the caller hears of the event.
        pageRunChanged(effect.event);
        onRunChangeRef.current?.(effect.event);
        return;
      case "startPlayback": {
        const { runId, sessionId, utteranceId, from, to, fromUnit } = effect;
        const range = { from, to };
        handOver(utteranceId, range);
        // However it ended: the machine knows, the promise does not say.
        const settled = (): void => store.dispatch({ type: "runSettled", runId });
        void playUnits(sessionId, preparations.runUnitsOf(utteranceId), fromUnit, range)
          .then(settled)
          .catch(settled);
        return;
      }
      case "stopPlayback":
        stopPlayback();
        return;
      case "finishUtterance":
        // Marks it heard AND moves the queue on; the autoplay effect below is
        // what turns that advance into sound.
        finishUtterance(effect.sessionId, effect.utteranceId);
        return;
      case "markHeard":
        markHeard(effect.sessionId, effect.utteranceId);
        return;
      case "moveQueue":
        dispatchQueue(effect.sessionId, { type: effect.command, from: effect.from });
        return;
      case "speak":
        speak(effect.sessionId, effect.part);
        return;
      case "unlock":
        unlock();
        return;
      default:
        // An effect without a case here does not compile.
        effect satisfies never;
    }
  };
  // On every commit, so the runner is always the committed render's and never
  // one React threw away. An insertion effect, because it runs before every
  // layout and passive effect in the tree: no effect, a child's included, can
  // dispatch before the store is connected.
  useInsertionEffect(() => {
    store.connect(runEffect, setView);
  });

  /**
   * The language to prepare an utterance in, `undefined` while the port cannot
   * place its key. `preparations` keeps what it prepared, so a later voice
   * change reaches only the next answer, and a page on its next Play.
   */
  const languageOf = useCallback(
    (utterance: Utterance): VoiceLanguage | undefined => languageForKey(utterance.sessionId),
    [languageForKey],
  );

  useSynthesisAhead({
    channel,
    languageOf,
    lookedAtSessionId,
    portChanges,
    preparations,
    runEnds,
    store,
    visibleReturns,
  });

  // Asked when the pause is taken and again on every move of the paused cell's
  // queue, the machine's own `moveQueue` included.
  useEffect(() => {
    if (pausedSessionId === null) return;
    const queue = queueFor(pausedSessionId);
    store.dispatch({
      type: "heldRunChecked",
      pausedSessionId,
      underId: utteranceUnderCursor(queue)?.id ?? null,
      cursor: queue.cursor,
      pendingCount: queue.pending.length,
    });
  }, [pausedSessionId, queueFor, store]);

  /**
   * Named rather than looked up: a page speaks an utterance that the
   * `utteranceFor` of the render the click happened in has not seen yet.
   */
  const speakUtterance = useCallback<SpeakUtterance>(
    (sessionId, utterance, part, fromUnit = 0) => {
      store.dispatch({
        type: "playRequested",
        sessionId,
        utteranceId: utterance.id,
        part,
        range: partRange(preparations.prepareRun(utterance, languageOf(utterance)), part),
        fromUnit,
      });
    },
    [languageOf, preparations, store],
  );

  const speak = useCallback(
    (sessionId: string, part: RunPart): void => {
      const utterance = utteranceFor(sessionId);
      if (!utterance) return;
      speakUtterance(sessionId, utterance, part);
    },
    [speakUtterance, utteranceFor],
  );

  const { speakDocument, stopDocument, runChanged: pageRunChanged } = usePageSpeech({
    channel,
    languageOf,
    onPageForgotten,
    preparations,
    speakUtterance,
    store,
    unlock,
  });

  /**
   * The scrubber's segments: the units of the utterance under the cursor. Asked
   * on every render of every cell, and a Map lookup after the first time.
   */
  const unitsFor = useCallback(
    (sessionId: string): readonly SpeechUnit[] => {
      const utterance = utteranceUnderCursor(queueFor(sessionId));
      if (!utterance) return NO_UNITS;
      return preparations.prepare(utterance, languageOf(utterance)).units;
    },
    [languageOf, preparations, queueFor],
  );
  const progressFor = useProgressIn(unitsFor, runProgressIn, runReadings.unitsFor);
  const hasSectionFor = useCallback(
    (sessionId: string): boolean => {
      const utterance = utteranceUnderCursor(queueFor(sessionId));
      if (!utterance) return false;
      return preparations.prepare(utterance, languageOf(utterance)).sectionStart !== null;
    },
    [languageOf, preparations, queueFor],
  );

  const controls = useTransportControls({
    answerWaitingRef,
    channel,
    languageOf,
    player,
    preparations,
    runProgressFor: runReadings.progressFor,
    speak,
    speakDocument,
    speakUtterance,
    store,
  });

  /** The cells in autoplay as this render has them; see `AutoplayCell`. */
  const autoplayCells = autoplaySessionIds.map((sessionId): AutoplayCell => {
    const queue = queueFor(sessionId);
    const under = utteranceUnderCursor(queue);
    const behind = queue.cursor === 0 ? queue.pending : [];
    return {
      sessionId,
      owed: under ? [under, ...behind] : [],
      underId: under?.id ?? null,
      heardIds: heardFor(sessionId),
    };
  });
  /**
   * Each autoplay cell with what it is owed, as one string so the turn below is
   * asked for when any of them moves and not on every render.
   */
  const autoplayKey = autoplayCells
    .map(({ sessionId, owed }) => [sessionId, ...owed.map(({ id }) => id)].join("\u0000"))
    .join("\u0001");

  useEffect(() => {
    store.dispatch({ type: "autoplayCellsChanged", cells: autoplayCells });
    // Only when the set of autoplay cells changes; the cells are this render's.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoplaySessionIds]);

  // After the effect above, so a cell that just entered has its record.
  useEffect(() => {
    // Read per turn and not subscribed to: a change is for the next turn, never one of its own.
    const part = readPreference(preferences.speechAutoplayPart);
    store.dispatch({ type: "autoplayTurn", cells: autoplayCells, unlocked, part });
    // Keyed on `autoplayKey`, which folds in what every autoplay cell is owed,
    // and on `runEnds`, the queue's turn signal. The cells are this render's,
    // which is the render either of them moved in.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoplayKey, runEnds, speakUtterance, store, unlocked]);

  // Whether the voice fell silent — asked AFTER the autoplay turn above,
  // which is declared first and so runs first in the same commit: a queued
  // answer it started has already reported its `start`, and the alert following
  // the voice moves on rather than leaving and coming back.
  useEffect(() => {
    store.dispatch({ type: "silenceChecked" });
    // On `autoplayKey` too: a turn that had to step its cell is given a commit later.
  }, [autoplayKey, runEnds, store]);

  // Held and continued, read off the player rather than off `onPause` /
  // `onResume`, so every route to a pause is seen.
  useEffect(() => {
    store.dispatch({ type: "pausedChanged", pausedSessionId });
  }, [pausedSessionId, store]);

  /**
   * When the answer a play on this cell would start arrived — the utterance
   * under its cursor, the one `onSpeak` plays — or `null` once that is heard.
   * Only that one, and not an older unheard answer further down the history:
   * the idle transport ranks cells by what pressing play would actually say.
   */
  const oldestUnheardArrival = useCallback(
    (sessionId: string): number | null => {
      const under = utteranceUnderCursor(queueFor(sessionId));
      if (!under || heardFor(sessionId).has(under.id)) return null;
      return under.at;
    },
    [heardFor, queueFor],
  );

  return useMemo(
    () => ({
      stateFor,
      queueFor,
      heardFor,
      speechModeOf,
      autoplaySessionIds,
      onSpeak: controls.onSpeak,
      onPause: controls.onPause,
      onResume: controls.onResume,
      onStop: controls.onStop,
      onDone: controls.onDone,
      onClose: controls.onClose,
      onPrevious: controls.onPrevious,
      onNext: controls.onNext,
      onNewestAnswer: controls.onNewestAnswer,
      cycleSpeechMode: controls.cycleSpeechMode,
      unitsFor,
      hasSectionFor,
      hadRunFor: controls.hadRunFor,
      subscribeProgress,
      progressFor,
      runRangeFor,
      runReadings,
      unitDurationsFor,
      onJumpToUnit: controls.onJumpToUnit,
      onNextUnit: controls.onNextUnit,
      onPrevUnit: controls.onPrevUnit,
      onRestartUnit: controls.onRestartUnit,
      preparingSessionIds,
      // Run-level state, so it moves this object's identity when a run starts,
      // is held or ends, never on the 4 Hz clock: `progress` and `unitDurations`
      // stay out, and `useSpeechHost.preload.test.ts` (identity) pins that.
      speakingSessionId,
      pausedSessionId,
      onSeekBackward,
      // The idle transport's readings; see `idleTransportTarget.ts`.
      oldestUnheardArrival,
      lastSpokenSessionId,
      steppedSessionId,
      isSessionOpen,
      speakDocument,
      stopDocument,
    }),
    [
      autoplaySessionIds,
      controls.cycleSpeechMode,
      controls.hadRunFor,
      hasSectionFor,
      heardFor,
      isSessionOpen,
      lastSpokenSessionId,
      oldestUnheardArrival,
      controls.onClose,
      controls.onDone,
      controls.onJumpToUnit,
      controls.onNewestAnswer,
      controls.onNext,
      controls.onNextUnit,
      controls.onPause,
      controls.onPrevUnit,
      controls.onPrevious,
      controls.onRestartUnit,
      controls.onResume,
      onSeekBackward,
      controls.onSpeak,
      controls.onStop,
      pausedSessionId,
      preparingSessionIds,
      progressFor,
      queueFor,
      runRangeFor,
      runReadings,
      speakDocument,
      speakingSessionId,
      speechModeOf,
      stateFor,
      steppedSessionId,
      stopDocument,
      subscribeProgress,
      unitDurationsFor,
      unitsFor,
    ],
  );
}
