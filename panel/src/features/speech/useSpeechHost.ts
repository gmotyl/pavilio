/**
 * The one place the channel and the player meet.
 *
 * Hosted **once per panel**, never per surface and never per cell: the player
 * owns a single `<audio>` element, so a second host would be a second element
 * and "only one thing speaks" would stop being structural. Two surfaces can be
 * on screen at once (ProjectView's and the terminal drawer's), so this hook has
 * exactly one call site — `SpeechHostProvider` — and surfaces read its value
 * from context. The channel is hoisted with it so every cell in the panel reads
 * the same speech modes and the same state.
 *
 * The coupling stays one-way. `useUtteranceChannel` still imports nothing from
 * the player; this module passes the player's `speakingSessionId` *into* the
 * channel on every render, and calls `markHeard` itself. That is the whole
 * reason this file exists.
 *
 * It is also where **warming** is asked for, for the same reason: warming needs
 * the channel's arrivals and the player's voice and cache, and neither of those
 * two may reach across to the other. The channel stays pure text work; this
 * module reads `warmableUtterances` and hands the channel back the cells still
 * waiting for their audio — {@link SpeechHost.preparingSessionIds}, the red the
 * control shows before anyone has clicked anything.
 *
 * What a run is, how it ends and which ending counts as heard are decided by
 * the speech-host machine (`speechHostRun.ts`), and so is what is synthesized
 * ahead of a click, in which order, and when it is called off
 * (`speechHostSynthesis.ts`), and which answers speak by themselves
 * (`speechHostAutoplay.ts`): this hook builds their events and runs the effects
 * the store (`speechHostStore.ts`) does not run itself.
 */
import { useCallback, useEffect, useInsertionEffect, useMemo, useRef, useState } from "react";
import { alerts } from "../alerts/store";
import { speechFailureAlert } from "./failureAlert";
import { createPlayhead, type Playhead } from "./playhead";
import { createPreparations, NO_UNITS, type Preparations } from "./preparations";
import { pageSpeechText } from "./pageText";
import { loadPageList, prunePage } from "./pageCache";
import type { AutoplayCell } from "./speechHostAutoplay";
import type { HostView } from "./speechHostMachine";
import { createSpeechHostStore, type HostEffect, type SpeechHostStore } from "./speechHostStore";
import type { SpeechHost, SpeechHostOptions } from "./speechHostTypes";
import type { SpeechUnit, Utterance } from "./types";
import { useSpeechPlayer, type SpeechPlaybackError, type SpeechProgress } from "./useSpeechPlayer";
import { useSynthesisAhead } from "./useSynthesisAhead";
import { useTransportControls } from "./useTransportControls";
import { useUtteranceChannel } from "./useUtteranceChannel";
import type { VoiceLanguage } from "./voiceLanguage";
import { utteranceUnderCursor } from "./utteranceQueue";

export type {
  AnswerWaitingPort,
  PageSpeech,
  SpeechHost,
  SpeechHostOptions,
  SpeechRunEvent,
} from "./speechHostTypes";

/**
 * A page utterance's id: the FNV-1a hash of its key and its text, so pressing
 * Play on an unchanged page lands the same utterance — and finds its
 * preparation and its synthesis — while an edited page lands a new one, and
 * two pages that happen to hold the same text never share an id (nor the
 * abort, warm and heard state keyed on it).
 */
function pageUtteranceId(key: string, text: string): string {
  const input = `${key}\u0000${text}`;
  let hash = 0x811c9dc5;
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return `doc-${(hash >>> 0).toString(16).padStart(8, "0")}`;
}

/** Every session counts as open when the panel says nothing about it. */
const ALWAYS_OPEN = (): boolean => true;

export function useSpeechHost({
  onAnswer,
  isSessionOpen = ALWAYS_OPEN,
  onRunChange,
  voiceFor,
  projectFor,
  languageFor,
  answerWaiting,
  lookedAtSessionId = null,
}: SpeechHostOptions): SpeechHost {
  /**
   * `onRunChange`, mirrored: it is called while an effect of the machine runs,
   * and a play's identity, which the whole grid depends on, must not follow it.
   */
  const onRunChangeRef = useRef(onRunChange);
  useEffect(() => {
    onRunChangeRef.current = onRunChange;
  }, [onRunChange]);
  /**
   * `voiceFor`, mirrored for the same reason: the store reads it at each warm
   * and preload, and outlives the render that handed the callback in.
   */
  const voiceForRef = useRef(voiceFor);
  useEffect(() => {
    voiceForRef.current = voiceFor;
  }, [voiceFor]);
  /**
   * `languageFor`, mirrored the same way: every preparation reads it, and the
   * warming effect and the transport must not follow the caller's callback.
   */
  const languageForRef = useRef(languageFor);
  /**
   * Bumped each time the caller hands in a new port after the first: a new
   * port may answer for a key it could not place before, so the warming
   * effect, which skips what the port cannot answer yet, takes it as an
   * opportunity, like a reconnect.
   */
  const [portChanges, setPortChanges] = useState(0);
  const firstPortRef = useRef(true);
  useEffect(() => {
    languageForRef.current = languageFor;
    if (firstPortRef.current) {
      firstPortRef.current = false;
      return;
    }
    setPortChanges((count) => count + 1);
  }, [languageFor]);
  /** The port as the channel takes it: stable, reading the mirror when asked. */
  const languageForKey = useCallback(
    (sessionId: string): VoiceLanguage | undefined => languageForRef.current(sessionId),
    [],
  );
  /**
   * The port as the channel takes it. The channel only asks whether a text
   * prepares to anything — a count, never kept — so a language not known yet
   * reads as English, the provisional preparation's.
   */
  const languageForChannel = useCallback(
    (sessionId: string): VoiceLanguage => languageForKey(sessionId) ?? "en",
    [languageForKey],
  );
  /**
   * `answerWaiting`, mirrored for the same reason: `onPrevious` and `onNext`
   * are transport identities the grid and the media keys hold on to.
   */
  const answerWaitingRef = useRef(answerWaiting);
  useEffect(() => {
    answerWaitingRef.current = answerWaiting;
  }, [answerWaiting]);
  /** What has been prepared, per utterance: see `preparations.ts`. */
  const [preparations] = useState<Preparations>(createPreparations);
  /**
   * The runs, the syntheses and their rules, outside React; see
   * `speechHostStore.ts`. State rather than a ref, so a development double
   * mount keeps the one store. It reads the voice through the mirror and the
   * units from the preparations, so it never holds on to one render's values.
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
  /** The readings that move at 4 Hz, kept off the value this hook returns: see `playhead.ts`. */
  const [playhead] = useState<Playhead>(createPlayhead);
  /**
   * Times the tab came back into view since mount: a warming opportunity. A
   * socket that stayed OPEN while the tab was hidden publishes no reconnect
   * frame, so the channel's `reconnects` alone would miss the return.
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

      // A systemic synthesis failure has no pip to fall back to — the player has
      // already stopped — so an alert is the only thing that tells the user the
      // silence is a failure rather than the end of the answer. Every kind must
      // land somewhere: having a handler at all suppresses the player's own
      // `console.error` fallback. Worded by the TtsError the player carries as
      // `cause`, when there is one.
      alerts.error(speechFailureAlert(error));
    },
    [store],
  );

  const player = useSpeechPlayer({ onError, voiceFor, projectFor });
  /**
   * Destructured on purpose, and depended on **as methods** everywhere below —
   * never as `player`.
   *
   * `useSpeechPlayer` memoizes its return value on `progress` and
   * `unitDurations`, so the player OBJECT changes identity on every
   * `timeupdate`: roughly 4 Hz while anything is speaking. Each of its methods
   * is individually `useCallback`-stable, so a callback that names the methods
   * it uses is stable too — while one that names `player` inherits the whole
   * churn. Nine of the callbacks below did, which handed 4 Hz back to the
   * `GridSpeech` memo and re-rendered every bar in the grid through the
   * `speech` prop — precisely what moving the playhead onto an external store
   * was done to prevent. `useSpeechHost.preload.test.ts` (identity) is the pin.
   *
   * The readings in here are state, not methods, and they change on run
   * transitions rather than on the clock: a host identity that moves when a
   * cell starts or stops speaking is the point of those fields.
   */
  const {
    pausedSessionId,
    play: playUnits,
    progress,
    // Handed out under the transport's own name and otherwise untouched: it
    // takes seconds and nothing else, because a seek has exactly one possible
    // subject — the run in the element — and no session to guard against.
    seekBackward: onSeekBackward,
    speakingSessionId,
    stop: stopPlayback,
    unitDurations,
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

  // The channel never observes playback or synthesis, so everything it needs to
  // know about either has to be handed to it on every render. Forgetting one of
  // these deletes that state from the grid.
  const channel = useUtteranceChannel({
    speakingSessionId,
    pausedSessionId,
    waitingForSynthesis,
    // The warm this module owns, handed back so one function — `stateFor` —
    // answers the whole of the control's question.
    preparingSessionIds,
    // A catch-up after a reconnect is SHOWN, never spoken: see ADR 0017.
    recordAutoplayed,
    onAnswer,
    languageFor: languageForChannel,
  });
  const {
    arriveLocal,
    autoplaySessionIds,
    dispatchQueue,
    drop: dropKey,
    finishUtterance,
    heardFor,
    markHeard,
    queueFor,
    speechModeOf,
    stateFor,
    utteranceFor,
  } = channel;

  /** Runs one effect of the machine; a playback that settles comes back as an event. */
  const runEffect = (effect: HostEffect): void => {
    switch (effect.type) {
      case "notifyRun":
        onRunChangeRef.current?.(effect.event);
        return;
      case "startPlayback": {
        const { runId, sessionId, utteranceId, fromUnit } = effect;
        playhead.handOver(utteranceId);
        // However it ended: the machine knows, the promise does not say.
        const settled = (): void => store.dispatch({ type: "runSettled", runId });
        void playUnits(sessionId, preparations.unitsOf(utteranceId), fromUnit)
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
        finishUtterance(effect.sessionId);
        return;
      case "markHeard":
        markHeard(effect.sessionId);
        return;
      case "moveQueue":
        dispatchQueue(effect.sessionId, { type: effect.command });
        return;
      case "speak":
        speak(effect.sessionId);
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
   * The language an utterance is prepared in: its key's voice language, read
   * from the `languageFor` port at the moment of preparation — a cell's from
   * its session's voice, a page's (`doc:` key) from its project's voice, which
   * the port resolves for that key. Asked once per utterance in effect:
   * `preparations` keeps what it prepared by id, so a later voice change leaves
   * an utterance already prepared alone (a page is re-prepared on its next
   * Play; see `speakDocument`). `undefined` while the port does not know yet;
   * see `Preparations.prepare`.
   */
  const languageOf = useCallback(
    (utterance: Utterance): VoiceLanguage | undefined => languageForKey(utterance.sessionId),
    [languageForKey],
  );
  /** Each spoken page's key → the id of the utterance it landed. */
  const pageUtterancesRef = useRef<Map<string, string>>(new Map());

  useSynthesisAhead({
    channel,
    languageOf,
    lookedAtSessionId,
    portChanges,
    preparations,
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
   * Play one named utterance in a cell. Named rather than looked up, because
   * the transport moves the cursor and then plays what it moved onto, and the
   * `utteranceFor` of the render the click happened in still points at where
   * the cursor WAS.
   */
  const speakUtterance = useCallback(
    (sessionId: string, utterance: Utterance, fromUnit = 0): void => {
      const { units } = preparations.prepare(utterance, languageOf(utterance));
      store.dispatch({
        type: "playRequested",
        sessionId,
        utteranceId: utterance.id,
        unitCount: units.length,
        fromUnit,
      });
    },
    [languageOf, preparations, store],
  );

  const speak = useCallback(
    (sessionId: string): void => {
      const utterance = utteranceFor(sessionId);
      if (!utterance) return;
      speakUtterance(sessionId, utterance);
    },
    [speakUtterance, utteranceFor],
  );

  /**
   * Calls a page utterance's work off, and drops what is kept of it: its warm
   * mark and its preparation. Only ever called with a page id (`pageUtteranceId`),
   * which no cell utterance shares, so answers keep their caches.
   */
  const forgetPageUtterance = useCallback(
    (id: string): void => {
      store.dispatch({ type: "utteranceForgotten", utteranceId: id });
      preparations.forget(id);
    },
    [preparations, store],
  );

  const speakDocument = useCallback(
    ({ key, text: source, startUnit = 0 }: { key: string; text: string; startUnit?: number }): void => {
      // The page's source as its surface loaded it; what is spoken — and
      // hashed into the id — is that source without its frontmatter.
      const text = pageSpeechText(source);
      const utterance: Utterance = {
        id: pageUtteranceId(key, text),
        sessionId: key,
        text,
        at: Date.now(),
      };
      // A page holds one utterance: an edited page's new text replaces the
      // old one rather than queueing behind it.
      const previousId = pageUtterancesRef.current.get(key);
      if (previousId !== undefined && previousId !== utterance.id) {
        // Everything kept per page utterance goes with it, as `stopDocument`
        // forgets it: the old text coming back must warm (and show red) afresh,
        // and an edited page must not leave its old preparation behind.
        forgetPageUtterance(previousId);
        dropKey(key);
      }
      // The same text keeps its id, so a page prepared before a voice change
      // would otherwise play on in the old voice's language. Its preparation
      // and warm go, and it is prepared afresh in the language the port gives
      // now: a page's language follows its voice from Play to Play.
      const language = languageOf(utterance);
      const held = preparations.held(utterance.id);
      if (held && held.language !== language) {
        forgetPageUtterance(utterance.id);
      }
      pageUtterancesRef.current.set(key, utterance.id);
      arriveLocal(utterance);

      // What `onSpeak` does, on the utterance named here: the channel's
      // `utteranceFor` of this render has not seen the arrival yet.
      unlock();
      const { units } = preparations.prepare(utterance, language);
      if (units.length === 0) {
        // Nothing to say: the key stays `empty`, as the channel left it — and
        // the page's previous text, if it is still playing, stops with it
        // rather than speaking on under a key that no longer holds it.
        store.dispatch({ type: "stopRequested", sessionId: key, onlyOwnRun: true });
        return;
      }
      // The page's cached units, then its orphans dropped: listed first, so
      // the prune mirrors what the list loaded, and the prune hashes every
      // unit, which is what lets the bar read their state synchronously. In
      // the background, never awaited: unit 0 must not wait on two round trips,
      // and `pageAudio` asks the server per unit anyway. Both swallow their own
      // failures — an unreachable cache plays the page as if there were none,
      // and raises nothing.
      //
      // The prune runs only while this revision is still the page's
      // utterance: a delayed list of an older revision, landing after the
      // page was edited and replayed, would otherwise keep only the old units
      // and delete the newer revision's audio. Checked before the prune starts
      // and handed to it, which checks again before its POST and before it
      // deletes anything locally.
      const isCurrent = (): boolean => pageUtterancesRef.current.get(key) === utterance.id;
      void loadPageList(key)
        .then(() => {
          if (!isCurrent()) return;
          return prunePage(key, units, { isCurrent });
        })
        .catch(() => {});
      // A non-number has no unit to clamp to, so it is 0; otherwise clamped
      // into the units, as `speakUtterance` clamps a segment click's.
      const start = Math.min(
        Math.max(Number.isFinite(startUnit) ? Math.trunc(startUnit) : 0, 0),
        units.length - 1,
      );
      // A local utterance is never warmed on arrival, so the unit the run
      // starts at is warmed here — the same warm the click then finds in
      // flight, and the same red until it lands.
      store.dispatch({
        type: "pageWarmRequested",
        utteranceId: utterance.id,
        sessionId: key,
        unit: start,
        unitCount: units.length,
      });
      speakUtterance(key, utterance, start);
    },
    [
      arriveLocal,
      dropKey,
      forgetPageUtterance,
      languageOf,
      preparations,
      speakUtterance,
      store,
      unlock,
    ],
  );

  const stopDocument = useCallback(
    (key: string): void => {
      store.dispatch({ type: "stopRequested", sessionId: key, onlyOwnRun: true });
      const id = pageUtterancesRef.current.get(key);
      pageUtterancesRef.current.delete(key);
      // Its work is called off and its warm mark forgotten, so the next Play warms
      // (and shows red) afresh rather than trusting a warm this stop called off.
      store.dispatch({ type: "pageStopped", sessionId: key, utteranceId: id ?? null });
      if (id !== undefined) preparations.forget(id);
      dropKey(key);
    },
    [dropKey, preparations, store],
  );

  /**
   * The scrubber's segments: the units of the utterance the cell's cursor is
   * on. Preparation is memoized per utterance id and costs no synthesis, so
   * calling this on every render of every cell is a Map lookup after the first
   * — and it is what lets the bar draw the whole response before a single unit
   * has been synthesized.
   */
  const unitsFor = useCallback(
    (sessionId: string): readonly SpeechUnit[] => {
      const utterance = utteranceUnderCursor(queueFor(sessionId));
      if (!utterance) return NO_UNITS;
      return preparations.prepare(utterance, languageOf(utterance)).units;
    },
    [languageOf, preparations, queueFor],
  );

  useEffect(() => {
    playhead.mirror({ progress, unitDurations, speakingSessionId });
  }, [playhead, progress, speakingSessionId, unitDurations]);

  const subscribeProgress = playhead.subscribe;

  // Both depend on `queueFor`: a reading belongs to an utterance, not to a cell,
  // and the cursor says which one the bar is on. It moves with a queue, not on
  // the clock.
  const progressFor = useCallback(
    (sessionId: string): SpeechProgress | null =>
      playhead.progressFor(sessionId, utteranceUnderCursor(queueFor(sessionId))?.id ?? null),
    [playhead, queueFor],
  );

  const unitDurationsFor = useCallback(
    (sessionId: string): ReadonlyMap<number, number> =>
      playhead.durationsFor(utteranceUnderCursor(queueFor(sessionId))?.id ?? null),
    [playhead, queueFor],
  );

  const controls = useTransportControls({
    answerWaitingRef,
    channel,
    languageOf,
    player,
    preparations,
    progressFor,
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
    // Only when the set of autoplay cells changes; `autoplayCells` is this render's.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoplaySessionIds]);

  // After the effect above, so a cell that just entered has its record.
  useEffect(() => {
    store.dispatch({ type: "autoplayTurn", cells: autoplayCells, unlocked });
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
  }, [runEnds, store]);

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
      onPrevious: controls.onPrevious,
      onNext: controls.onNext,
      onNewestAnswer: controls.onNewestAnswer,
      cycleSpeechMode: controls.cycleSpeechMode,
      unitsFor,
      subscribeProgress,
      progressFor,
      unitDurationsFor,
      onJumpToUnit: controls.onJumpToUnit,
      onNextUnit: controls.onNextUnit,
      onPrevUnit: controls.onPrevUnit,
      preparingSessionIds,
      // The three the OS transport reads. They are run-level state, so they
      // move this object's identity when a run starts, is held or ends — which
      // is exactly when every cell's state changed anyway. Not on the 4 Hz
      // clock: `progress` and `unitDurations` stay out on the store, and
      // `useSpeechHost.preload.test.ts` (identity) is the pin that says so.
      speakingSessionId,
      pausedSessionId,
      onSeekBackward,
      // The idle transport's readings. `lastSpokenSessionId` moves only when
      // a run starts in a different cell, `steppedSessionId` on a step press
      // and the next run start; `oldestUnheardArrival` with the queue and the
      // heard set, which move this object already. `isSessionOpen` is the
      // panel's, handed through.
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
      heardFor,
      isSessionOpen,
      lastSpokenSessionId,
      oldestUnheardArrival,
      controls.onJumpToUnit,
      controls.onNewestAnswer,
      controls.onNext,
      controls.onNextUnit,
      controls.onPause,
      controls.onPrevUnit,
      controls.onPrevious,
      controls.onResume,
      onSeekBackward,
      controls.onSpeak,
      controls.onStop,
      pausedSessionId,
      preparingSessionIds,
      progressFor,
      queueFor,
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

export default useSpeechHost;
