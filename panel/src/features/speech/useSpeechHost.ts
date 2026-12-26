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
 * (`speechHostSynthesis.ts`): this hook builds their events and runs the
 * effects the store (`speechHostStore.ts`) does not run itself.
 */
import { useCallback, useEffect, useInsertionEffect, useMemo, useRef, useState } from "react";
import { alerts } from "../alerts/store";
import { dropSession, enqueue, next, type QueuedAnswer } from "./autoplayQueue";
import { isDocSpeechKey } from "./docKey";
import { speechFailureAlert } from "./failureAlert";
import { createPlayhead, type Playhead } from "./playhead";
import { createPreparations, NO_UNITS, type Preparations } from "./preparations";
import { pageSpeechText } from "./pageText";
import { loadPageList, prunePage } from "./pageCache";
import type { Effect, HostView } from "./speechHostMachine";
import type { CellWork } from "./speechHostSynthesis";
import { createSpeechHostStore, type SpeechHostStore } from "./speechHostStore";
import type { SpeechHost, SpeechHostOptions } from "./speechHostTypes";
import type { SpeechUnit, Utterance } from "./types";
import { useSpeechPlayer, type SpeechPlaybackError, type SpeechProgress } from "./useSpeechPlayer";
import { useUtteranceChannel } from "./useUtteranceChannel";
import type { VoiceLanguage } from "./voiceLanguage";
import { MAX_PENDING, MAX_PREVIOUS, utteranceUnderCursor } from "./utteranceQueue";
import { notePlayPress } from "./playPresses";

export type {
  AnswerWaitingPort,
  PageSpeech,
  SpeechHost,
  SpeechHostOptions,
  SpeechRunEvent,
} from "./speechHostTypes";

/**
 * How many utterances an autoplay cell's record keeps.
 *
 * The record is only ever asked about the utterance UNDER THE CURSOR, and the
 * cursor can only ever land on an utterance the queue holds — its history, the
 * answer it is on, and the ones waiting behind it. That is
 * `MAX_PREVIOUS + 1 + MAX_PENDING` at its very widest, so an id older than the
 * newest eleven recorded has fallen out of the queue's reach and can never be
 * asked about again. The same argument bounds the channel's `heard` set, and
 * for the same reason: unbounded, this would grow for as long as one cell
 * stays in autoplay.
 *
 * Derived from the queue's own constants rather than written as `11`, so a
 * deeper history cannot silently make the record too short.
 */
const MAX_AUTOPLAYED = MAX_PREVIOUS + 1 + MAX_PENDING;

/**
 * Records that autoplay has no further business with this utterance, dropping
 * the oldest record once the bound is reached.
 *
 * Re-recording moves an id to the newest end: a `Set` keeps insertion order,
 * and an utterance the transport has just landed on again is the last one that
 * should be forgotten.
 */
function rememberAutoplayed(remembered: Set<string>, utteranceId: string): void {
  remembered.delete(utteranceId);
  remembered.add(utteranceId);
  for (const oldest of remembered) {
    if (remembered.size <= MAX_AUTOPLAYED) break;
    remembered.delete(oldest);
  }
}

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
  /**
   * The utterance the player was last handed. Not the store's current run, which
   * is gone the moment it ends: the measurements outlive the run, and this is
   * what says whose they are.
   */
  const playingUtteranceRef = useRef<string | null>(null);
  /**
   * Each autoplay cell's utterances that autoplay is done with, so none is
   * played twice. One record per cell in autoplay — keyed by session, created
   * when the cell enters autoplay and dropped when it leaves.
   *
   * A SET rather than the one slot it used to be, because the records are no
   * longer all about the utterance under the cursor. A catch-up records the
   * answer it RECOVERED, which a speaking or paused cell queues behind the live
   * run and which a cursor parked in the history is not on — so a single slot
   * was overwritten with an id the guard never compares against, leaving the
   * cursor's own utterance unrecorded and the effect free to start it again:
   * the live run restarted from unit 0, and a silent step back spoke the answer
   * it had stepped onto. One record per utterance is the honest shape for a
   * question asked per utterance. Bounded by {@link MAX_AUTOPLAYED}.
   */
  const autoplayedRef = useRef<Map<string, Set<string>>>(new Map());
  /**
   * The answers autoplay cells are owed, across the grid, in arrival order —
   * see `autoplayQueue.ts`. Per host, and that is panel-wide: there is one host
   * per panel (`SpeechHostProvider`), and one element for it to speak through.
   */
  const autoplayQueueRef = useRef<readonly QueuedAnswer[]>([]);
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
    pause: pausePlayback,
    pausedSessionId,
    play: playUnits,
    progress,
    resume: resumePlayback,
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
  /**
   * The cursor moved under an autoplay cell, and whatever that move is owed has
   * been settled HERE — so the utterance it landed on is recorded as already
   * autoplayed, and the autoplay effect does not act on it a second time.
   *
   * Three callers, for what read as three different reasons and are really one.
   * In `onNext` the move IS played there, so without this record the effect
   * would see "the autoplay cell's utterance changed" and start the same answer
   * twice. In `onPrevious` the move is deliberately NOT played — and the record
   * is what makes that stick, because the effect watches the utterance under
   * the cursor and a backward step changes it exactly as an arrival would. Drop
   * the call there and the autoplay cell speaks the answer the user stepped back
   * to read, through the autoplay path rather than the transport's; the press
   * is silent everywhere except the one state Greg actually listens in. And the
   * channel's catch-up calls it for an answer recovered after a reconnect,
   * where the effect would otherwise ABSORB the arrival — returning to the
   * application is no gesture — and lose its spoken form for good (ADR 0017).
   *
   * Those three callers name the utterance the cursor LANDED on; the catch-up
   * names one that may be queued behind a live run or sitting in front of a
   * cursor parked in the history. That is why the record is a set: it has to
   * hold what the cursor is on and what was recovered at the same time.
   *
   * So this is not "mark it played". Nothing about `heard`, the unplayed count
   * or the pips passes through here — those are `markHeard` / `finishUtterance`
   * — and a silent step leaves every one of them alone. It is narrower than its
   * name: *autoplay has no further business with this utterance*. Only the
   * autoplay cell has such a record to corrupt.
   *
   * Declared above the channel, which is where the autoplay cells come from, so
   * it reads the per-cell records rather than the modes — and is stable for the
   * whole life of the host, which is what keeps the channel's catch-up effect
   * off it.
   */
  const recordAutoplayed = useCallback((sessionId: string, utteranceId: string): void => {
    const record = autoplayedRef.current.get(sessionId);
    if (record) rememberAutoplayed(record, utteranceId);
  }, []);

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
    cycleSpeechMode: cycleChannelSpeechMode,
    dispatchQueue,
    drop: dropKey,
    finishUtterance,
    heardFor,
    markHeard,
    queueFor,
    reconnects,
    speechModeOf,
    stateFor,
    utteranceFor,
    warmableUtterances,
  } = channel;

  /** Runs one effect of the machine; a playback that settles comes back as an event. */
  const runEffect = (effect: Effect): void => {
    switch (effect.type) {
      case "notifyRun":
        onRunChangeRef.current?.(effect.event);
        return;
      case "startPlayback": {
        const { runId, sessionId, utteranceId, fromUnit } = effect;
        playingUtteranceRef.current = utteranceId;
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

  /**
   * Which answers are heard, read through a mirror by the warming effect rather
   * than as its dependency: `heardFor` moves on every `markHeard`, and warming
   * must not re-run for that. What changes after a request is the release
   * effect's business.
   */
  const heardForRef = useRef(heardFor);
  useEffect(() => {
    heardForRef.current = heardFor;
  }, [heardFor]);

  // The release effect: tells the machine what each cell with work out still
  // holds, and it calls off what is no longer wanted. `heardFor` and `queueFor`
  // move with every channel update, `speechModeOf` with every mode change and
  // `warmableUtterances` with every arrival, which is exactly when an answer can
  // have been heard, evicted, disarmed or superseded.
  useEffect(() => {
    const queuedIn = (sessionId: string): string[] => {
      const { current, previous, pending } = queueFor(sessionId);
      return [...(current ? [current] : []), ...previous, ...pending].map(({ id }) => id);
    };
    preparations.dropProvisional((sessionId, id) => queuedIn(sessionId).includes(id));
    // Every session with work out, pages included: one left out reads as empty.
    const cells = new Map<string, CellWork>();
    for (const { sessionId } of store.facts().synthesis.work.values()) {
      cells.set(sessionId, {
        queuedIds: queuedIn(sessionId),
        heardIds: heardFor(sessionId),
        mode: speechModeOf(sessionId),
        newestIds: warmableUtterances
          .filter(({ newest, utterance }) => newest && utterance.sessionId === sessionId)
          .map(({ utterance }) => utterance.id),
      });
    }
    store.dispatch({ type: "workReleased", cells });
  }, [heardFor, preparations, queueFor, speechModeOf, store, warmableUtterances]);

  // A host that unmounts calls off everything it still has out: queued warms
  // and preloads must not go on firing syntheses for a panel nobody is looking
  // at. React's development double mount runs this cleanup and then mounts the
  // SAME instance, store included, again: it warms afresh.
  useEffect(() => () => store.dispatch({ type: "unmounted" }), [store]);

  // The warming effect: every answer the transport can reach is offered to the
  // machine, which warms and preloads what it has not asked for yet.
  //
  // EVERY session is offered, not only the autoplay ones (Greg: "arm all, I
  // will use TTS most of the time"). Without a warm the first click pays for
  // loading the synthesis engine, a DRM token and a fresh WebSocket handshake —
  // seconds of nothing, which reads as a dead button. The cost is one small
  // synthesis per arriving response, and unit 0 is deliberately its heading or
  // first sentence.
  //
  // Each run is also the "next opportunity" for a preload a failed unit
  // stopped: an arrival, a mode change, a catch-up that surfaced something, a
  // realtime reconnect even when it surfaced nothing new (`reconnects`), the
  // tab coming back into view (`visibleReturns` — a socket that stayed OPEN
  // publishes no reconnect frame), or a new `languageFor` port (`portChanges` —
  // it may now place a session it could not, whose answer was left out). Those
  // three are read by nothing in the body: they are listed only so each
  // opportunity re-runs it, and a run that finds nothing new requests nothing.
  useEffect(() => {
    const entries = warmableUtterances.flatMap(({ utterance, mode, newest }) => {
      // Left out while the port does not know the language: see `warmingPass`.
      const language = languageOf(utterance);
      if (language === undefined) return [];
      const { id: utteranceId, sessionId, at } = utterance;
      const heard = heardForRef.current(sessionId).has(utteranceId);
      const unitCount = preparations.prepare(utterance, language).units.length;
      return [{ utteranceId, sessionId, at, mode, newest, heard, unitCount }];
    });
    store.dispatch({ type: "warmingPass", entries });
  }, [
    languageOf,
    portChanges,
    preparations,
    reconnects,
    store,
    visibleReturns,
    warmableUtterances,
  ]);

  // The looked-at cell goes first (design D6): on a change of look, and when the
  // warmable answers changed — an arrival in the looked-at cell is preloaded by
  // the pass above and promoted here, so it is not left behind other cells'
  // queued preloads. After the warming effect, so its requests exist.
  useEffect(() => {
    store.dispatch({ type: "cellLookedAt", sessionId: lookedAtSessionId });
  }, [lookedAtSessionId, store, warmableUtterances]);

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

  const onSpeak = useCallback(
    (sessionId: string): void => {
      notePlayPress(sessionId);
      // The click is the gesture the element needs; every later programmatic
      // play rides on it.
      unlock();

      // A run always plays the whole answer, so there is never a part-way
      // point to continue from: a click on a cell that has been heard replays
      // it from unit 0. Holding a run part-way is the player's `paused`, and
      // that click reaches `onResume`, never this.
      speak(sessionId);
    },
    [speak, unlock],
  );

  const onStop = useCallback(
    (sessionId: string): void => {
      store.dispatch({ type: "stopRequested", sessionId, onlyOwnRun: false });
    },
    [store],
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

  const onPause = useCallback(
    (sessionId: string): void => {
      // Nothing is stamped on the run: a pause does not END it. The run stays
      // `pending`, so the cell can still reach `heard` by playing out, and the
      // player keeps naming it as the speaking one — which is why `paused`
      // outranks `speaking` in the channel.
      //
      // Guarded on the session the player is actually running: the control
      // only offers a pause on that one cell, and a stray call from anywhere
      // else must not silence a run the user did not touch.
      if (speakingSessionId !== sessionId) return;
      pausePlayback();
    },
    [pausePlayback, speakingSessionId],
  );

  const onResume = useCallback(
    (sessionId: string): void => {
      if (pausedSessionId !== sessionId) return;
      notePlayPress(sessionId);
      // Deliberately NOT `player.unlock()`: the element is holding the paused
      // unit, so unlocking would play it here rather than through `resume()` —
      // and the gesture was already spent on the click that started the run.
      resumePlayback();
    },
    [pausedSessionId, resumePlayback],
  );

  const onPrevious = useCallback(
    (sessionId: string): void => {
      const queue = queueFor(sessionId);

      // THE WAVE IS A POSITION, and the step is taken HERE rather than in the bar.
      //
      // Three surfaces raise this callback — the row's control, the
      // `Ctrl+Shift+Arrow` chord (`useSpeechKeys`) and the OS media keys
      // (`useMediaSessionTransport`) — and they agreed about every other
      // transport rule before the wave existed. A wave step implemented in the
      // row alone is two transports: the chord would be a no-op on the very
      // cell a reload strands, and would step PAST the newest answer wherever
      // history exists. So the step lives where all three meet.
      //
      // What it is: the wave — the body handed over while the agent works — is
      // one position ABOVE the newest answer the cell holds, not a lid over it.
      // A backward press taken from there lands on the answer under the cursor
      // and moves the cursor no step. Without that, the first press back both
      // holds and steps, so the newest answer — the one the unread count is
      // about — is the single answer a backward walk never lands on. Invisible
      // on a cell with history; total on a reloaded tab, where the server's one
      // retained utterance is the only answer there is.
      //
      // The store decides it, not this file: the press is reported with what
      // only the host knows — whether an answer is under the cursor and whether
      // one lies behind it — and the store marks the transport, takes the hold
      // and answers where the press lands. Asking it in ONE event is also what
      // keeps the order right: the step is read off the state BEFORE the press
      // marks the send (a mark-only send no longer owns the body, so asked
      // afterwards "sent a draft, pressed Previous to re-read" would hold AND
      // step, skipping the newest answer).
      //
      // What lands on the cursor one step further back is read off the queue
      // as it stands now, because the dispatch below has not been applied to
      // this value yet. Asking `utteranceUnderCursor` rather than indexing
      // `previous` keeps the cursor's meaning in the file that owns it — and
      // reading `previous[0]` instead would quietly replay the newest step of
      // history however deep the listener had walked.
      const target = utteranceUnderCursor({ ...queue, cursor: queue.cursor + 1 });
      // The send wait's own rule rides on the same event: a transport press
      // gives the body back and leaves the mark on the play button. It lives
      // here rather than in the row for the same reason the step does — the
      // chord and the media keys are transport presses too.
      //
      // The hold is taken only by a press that goes somewhere (the store's
      // rule). The chord and the media keys ask no button whether it is
      // enabled, so a `Ctrl+Shift+←` on a cell with no history must not set a
      // hold that nothing in that run clears: `derive` answers a standing hold
      // with `SETTLED`, and the pane would stop handing over to the wave.
      const step = answerWaitingRef.current.transportBack(sessionId, {
        hasAnswerUnderCursor: utteranceUnderCursor(queue) !== null,
        hasOlderAnswer: target !== null,
      });
      // The transport is on this cell now, whatever the press turns out to
      // move: the idle play that follows stays here (`idleTransportTarget`).
      store.dispatch({ type: "cellStepped", sessionId });

      if (step === "offWave") {
        // A backward press is the user saying *I want the text*; the store
        // took the hold for this real move. The grant is spent even though the
        // cursor did not move — see the note on `unlock()` below. This branch
        // is the one that most needs it: on the reloaded cell it and the
        // forward step back onto the wave are the whole round trip, so
        // skipping it here leaves a tab that has interacted plenty and is
        // still locked.
        unlock();
        return;
      }

      // Nothing behind the cursor is a press with nowhere to go: the cursor is
      // already on the oldest answer the cell holds, or the cell has no
      // history at all. The reducer says the same; asking here is what keeps a
      // refused press from making a sound anyway.
      if (step === "none" || !target) return;

      // And the press is SILENT: the cursor moves and nothing else happens.
      //
      // Stepping back used to speak what it landed on, which made the backward
      // control the one transport press you could not use to *look* at
      // something. The case it fails is the ordinary one — walking the answers
      // a cell is holding to find which of them matters. Every step talked over
      // the last, so reading an older answer quietly meant not reaching it at
      // all. The play control is how the answer under the cursor is heard now,
      // which is exactly what it already did.
      //
      // `unlock()` STAYS, although this press no longer makes a sound, and the
      // reason is that it is not about this press. The browser hands out the
      // autoplay permission only from inside a gesture handler, and it attaches
      // to the element for good; spending it here costs nothing, because
      // `unlock` is guarded to run once per element and that once happens on a
      // source-less element on purpose. What it buys is the next thing that
      // wants to speak. A tab whose only interaction so far was stepping back
      // is not unlocked, and the autoplay effect below does not merely defer an
      // arrival in that state — it ABSORBS it, marking the utterance autoplayed
      // so the cell stays quiet ever after. Skimming the backlog and then
      // arming would silently eat the next answer. A free gesture is the
      // cheaper side of that trade by some distance.
      //
      // `recordAutoplayed` stays for a related reason, and see its own comment:
      // the autoplay effect watches the utterance under the cursor, so a
      // backward step looks to it exactly like an arrival. Without the record
      // an autoplay cell would speak the answer the user stepped back to read —
      // the press silenced everywhere except the state it is listened to in.
      // It records nothing about `heard`, so the unplayed count is untouched.
      unlock();
      dispatchQueue(sessionId, { type: "previous" });
      recordAutoplayed(sessionId, target.id);
    },
    [dispatchQueue, queueFor, recordAutoplayed, store, unlock],
  );

  const onNext = useCallback(
    (sessionId: string): void => {
      const queue = queueFor(sessionId);

      // THE LAST STEP BACK ONTO THE WAVE — the mirror of `onPrevious`'s, and
      // here for the same reason: every surface must take it.
      //
      // The gate is "nothing ahead of the cursor", NOT "the cursor is on
      // `current`". With a backlog the newest answer the cell holds is
      // `pending.at(-1)`, which is what the row's own unread mark counts, so
      // the wave sits above the BACKLOG and forward from `current` steps into
      // it. Releasing here on a queued cell would spend the hold without
      // moving, and cost a second press to go one place.
      //
      // As going back, the store decides it from what the host reports — the
      // cursor on `current`, and nothing queued ahead of it — and marks the
      // transport (the send wait's rule) in the same event, reading the step
      // before the mark. Onto the wave, it spends the hold too.
      const step = answerWaitingRef.current.transportForward(sessionId, {
        atNewest: queue.cursor === 0,
        pendingEmpty: queue.pending.length === 0,
      });
      // As on the backward press: the idle play that follows stays here.
      store.dispatch({ type: "cellStepped", sessionId });

      if (step === "ontoWave") {
        unlock();
        return;
      }

      // From history, next means "come back" — one step towards the newest
      // answer, which is the step in between rather than `current` whenever
      // the listener has walked further than one back. Otherwise it means
      // "skip ahead" into what is waiting. Either way the hold SURVIVES: it
      // stands for exactly as long as the cursor is below the wave, and is
      // spent above, by the branch this one falls through from.
      const returning = queue.cursor > 0;
      const target = returning
        ? utteranceUnderCursor({ ...queue, cursor: queue.cursor - 1 })
        : (queue.pending[0] ?? null);
      if (!returning && !target) return;

      // And the press is SILENT, exactly as `onPrevious` is — see its comment
      // for the reasoning, which holds in both directions and is only repeated
      // here in outline.
      //
      // Forward used to speak what it landed on, and the asymmetry was written
      // down as deliberate: forward was "the way into what is waiting". It is
      // no longer only that. The unread count says an answer is waiting and the
      // play control speaks it, while forward is also the one way back to the
      // wave — so the carve-out made the gesture that RETURNS to the waiting
      // state the loudest control on the row. Navigation moves the cursor;
      // audio starts from the arm switch or the play button, and from nothing
      // else.
      //
      // `unlock()` STAYS, although this press no longer makes a sound: it is
      // the browser's autoplay grant, handed out only from inside a gesture
      // handler and attached to the element for good. A tab whose only
      // interaction was navigating is a tab the autoplay effect ABSORBS the
      // next answer in — marking it autoplayed and staying quiet ever after —
      // so skimming and then arming would silently eat an answer.
      //
      // `recordAutoplayed` STAYS for the same reason it does on the backward
      // press, and it is what makes this silent on the ARMED cell too: the
      // autoplay effect watches the utterance under the cursor, so a step looks
      // exactly like an arrival to it. Without the record an autoplay cell would
      // speak the answer the user merely stepped onto — the press silenced
      // everywhere except the state it is listened to in. It records nothing
      // about `heard`, so the unplayed count is untouched.
      unlock();
      dispatchQueue(sessionId, { type: "next" });
      if (!target) return;

      recordAutoplayed(sessionId, target.id);
    },
    [dispatchQueue, queueFor, recordAutoplayed, store, unlock],
  );

  /**
   * The cursor, home — and **deliberately nothing else**.
   *
   * There is no `speakUtterance` here, and no `unlock` either. The pane raises
   * this when an answer landing released the hold it had on the text: the
   * listener had stepped back to re-read something and is, in all likelihood,
   * still listening to it. Moving the body to the answer that just landed is
   * what the arrival is owed; starting that answer's audio would cut off the
   * sentence they are hearing, and it is not what the release means.
   *
   * So the voice keeps reading whatever it was reading. The reducer's own
   * no-op discipline makes the common case — every arrival for a cell nobody
   * stepped back in — free: the cursor is already 0, the same queue object
   * comes back, and no cell re-renders.
   */
  const onNewestAnswer = useCallback(
    (sessionId: string): void => {
      dispatchQueue(sessionId, { type: "newest" });
    },
    [dispatchQueue],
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

  /**
   * The readings that move at 4 Hz, kept off the value this hook returns: see
   * `playhead.ts`. `progressFor` and `unitDurationsFor` depend on `queueFor`,
   * because a reading belongs to an utterance rather than to a cell and the
   * cursor is what says which utterance the bar is on. `queueFor` moves when a
   * queue does, which is not on the clock.
   */
  const [playhead] = useState<Playhead>(createPlayhead);
  useEffect(() => {
    playhead.mirror({
      progress,
      unitDurations,
      speakingSessionId,
      utteranceId: playingUtteranceRef.current,
    });
  }, [playhead, progress, speakingSessionId, unitDurations]);

  const subscribeProgress = playhead.subscribe;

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

  const onJumpToUnit = useCallback(
    (sessionId: string, unitIndex: number): void => {
      const utterance = utteranceUnderCursor(queueFor(sessionId));
      if (!utterance) return;

      notePlayPress(sessionId);
      unlock();
      // NOT `player.jumpToUnit`, for two independent reasons, either of which
      // on its own would be enough:
      //
      // 1. It is a no-op for a cell that has never spoken in this tab — the
      //    player learns a session's units from `play` and from nothing else,
      //    while the scrubber's segments exist from the moment the utterance
      //    ARRIVES. A segment that silently does nothing is the worst outcome
      //    the bar can produce, and that is precisely what it would be on the
      //    very first click of every cell.
      // 2. It reaches `play` behind the machine's back, so the run it
      //    supersedes would settle still `pending` — the one outcome
      //    that means "played to its end" — and the cell would be marked
      //    HEARD by a click that restarted it.
      //
      // Going through `speakUtterance` fixes both at once: it knows the
      // utterance, it prepares its units, and the machine supersedes the
      // outgoing run before starting the new one.
      speakUtterance(sessionId, utterance, unitIndex);
    },
    [queueFor, speakUtterance, unlock],
  );

  /**
   * Step the key's utterance one unit forward or back, from the unit under the
   * playhead (unit 0 for a key that is not running). Out of range does nothing
   * — the index is clamped and nothing new starts.
   *
   * A cell goes through `onJumpToUnit`, so `unlock()` and the superseded stamp
   * come with it. A page restarts through `speakDocument` with its own stored
   * text (the utterance's text is the page source already stripped, and the
   * same text keeps the same id, so the page is not re-landed).
   */
  const stepUnit = useCallback(
    (key: string, delta: 1 | -1): void => {
      const utterance = utteranceUnderCursor(queueFor(key));
      if (!utterance) return;
      const count = preparations.prepare(utterance, languageOf(utterance)).units.length;
      const current = progressFor(key)?.unitIndex ?? 0;
      const target = current + delta;
      if (target < 0 || target >= count) return;
      if (isDocSpeechKey(key)) {
        speakDocument({ key, text: utterance.text, startUnit: target });
        return;
      }
      onJumpToUnit(key, target);
    },
    [languageOf, onJumpToUnit, preparations, progressFor, queueFor, speakDocument],
  );

  const onNextUnit = useCallback((key: string): void => stepUnit(key, 1), [stepUnit]);
  const onPrevUnit = useCallback((key: string): void => stepUnit(key, -1), [stepUnit]);

  const cycleSpeechMode = useCallback(
    (sessionId: string): void => {
      // Cycling is a click too, and it is the gesture the autoplay that follows
      // will need — so it is spent on the element here rather than lost.
      unlock();
      cycleChannelSpeechMode(sessionId);
    },
    [cycleChannelSpeechMode, unlock],
  );

  /**
   * What each autoplay cell is owed by autoplay: the utterance under its cursor
   * and, while the cursor is on `current`, the answers waiting behind it — in
   * the order the cell would play them. The backlog is in here so that an
   * answer arriving for the SPEAKING cell takes its turn in the autoplay queue
   * at the moment it arrived, not at the moment its own run ended: otherwise an
   * answer from another cell that landed later would be spoken first.
   */
  const autoplayOwed = useCallback(
    (sessionId: string): Utterance[] => {
      const queue = queueFor(sessionId);
      const under = utteranceUnderCursor(queue);
      if (!under) return [];
      return queue.cursor === 0 ? [under, ...queue.pending] : [under];
    },
    [queueFor],
  );

  /**
   * Each autoplay cell with what it is owed, as one string so the effect below
   * runs when any of them moves and not on every render.
   */
  const autoplayKey = autoplaySessionIds
    .map(
      (sessionId) =>
        `${sessionId}\u0000${autoplayOwed(sessionId)
          .map((utterance) => utterance.id)
          .join("\u0000")}`,
    )
    .join("\u0001");

  useEffect(() => {
    // Entering autoplay does not speak what is already sitting in the cell:
    // autoplay is for utterances that ARRIVE while the cell is in it. A fresh
    // record per cell that just entered, because records belong to a cell and
    // say nothing about another; a cell still in autoplay keeps its own.
    const before = autoplayedRef.current;
    const after = new Map<string, Set<string>>();
    for (const sessionId of autoplaySessionIds) {
      const kept = before.get(sessionId);
      if (kept) {
        after.set(sessionId, kept);
        continue;
      }
      const remembered = new Set<string>();
      for (const owed of autoplayOwed(sessionId)) remembered.add(owed.id);
      after.set(sessionId, remembered);
    }
    // A cell that left autoplay gives up its turns: its answers stay unheard,
    // waiting for a click like any other cell's.
    for (const sessionId of before.keys()) {
      if (after.has(sessionId)) continue;
      autoplayQueueRef.current = dropSession(autoplayQueueRef.current, sessionId);
    }
    autoplayedRef.current = after;
    // `autoplayOwed` deliberately not a dependency: this must run when the set
    // of autoplay cells changes, and only then.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoplaySessionIds]);

  useEffect(() => {
    // 1. Enqueue. Every utterance an autoplay cell is owed that autoplay has
    //    not dealt with yet is recorded, and — with a gesture in hand — queued
    //    for its turn, oldest first across the cells. With no gesture yet it is
    //    ABSORBED instead: the browser would refuse anyway, and a tab that has
    //    just hydrated `/api/speech/latest` must not start talking on its own.
    //    A catch-up's recovered answers never get this far: the channel has
    //    already recorded them (ADR 0017), so they are shown, never queued.
    const arrived: Utterance[] = [];
    const owedIds = new Set<string>();
    for (const sessionId of autoplaySessionIds) {
      const record = autoplayedRef.current.get(sessionId);
      if (!record) continue;
      for (const owed of autoplayOwed(sessionId)) {
        owedIds.add(owed.id);
        if (record.has(owed.id)) continue;
        rememberAutoplayed(record, owed.id);
        if (unlocked) arrived.push(owed);
      }
    }
    // Stable, so answers that share a stamp keep the order they were found in.
    arrived.sort((left, right) => left.at - right.at);
    // An idle cell's newer answer replaces the older one under its cursor, so
    // the older one's queued turn is no longer owed: the newer answer takes
    // that turn over rather than queuing behind cells that answered between
    // the two. The speaking cell's backlog is still owed, so its next answer
    // keeps its own arrival place.
    for (const { sessionId, id } of arrived) {
      autoplayQueueRef.current = enqueue(
        autoplayQueueRef.current,
        { sessionId, utteranceId: id },
        (queued) => owedIds.has(queued.utteranceId),
      );
    }

    // 2. Dequeue — only between runs. A run that is still going, PAUSED
    //    included (a pause does not end it), keeps the element; the queue
    //    waits until it ends or a click replaces it. That is also what makes a
    //    manual play a barge-in rather than a queue jump: it holds the element
    //    until its own end, and only then does the queue resume.
    if (store.facts().run.current) return;
    if (!unlocked) {
      // No gesture: the head is absorbed exactly as an arrival is — recorded
      // already, and no audio. Unreachable while `unlocked` only ever goes
      // false → true, but the gate is the browser's, not this queue's.
      autoplayQueueRef.current = [];
      return;
    }

    // The oldest entry still worth speaking: its cell still in autoplay, the
    // answer still under the cell's cursor (a newer arrival or a transport
    // press moved it on), and not heard by hand in the meantime. Anything else
    // is stale and dropped on the way.
    const { turn, queue } = next(
      autoplayQueueRef.current,
      ({ sessionId, utteranceId }) =>
        speechModeOf(sessionId) === "autoplay" &&
        utteranceFor(sessionId)?.id === utteranceId &&
        !heardFor(sessionId).has(utteranceId),
    );
    autoplayQueueRef.current = queue;
    if (!turn) return;
    const utterance = utteranceFor(turn.sessionId);
    if (utterance) speakUtterance(turn.sessionId, utterance);
    // Keyed on `autoplayKey`, which already folds in what every autoplay cell
    // is owed, and on `runEnds`, which is the queue's turn signal. The reads
    // above are this render's, which is the render either of them moved in.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoplayKey, runEnds, speakUtterance, store, unlocked]);

  // Whether the voice fell silent — asked AFTER the autoplay effect above,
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
      onSpeak,
      onPause,
      onResume,
      onStop,
      onPrevious,
      onNext,
      onNewestAnswer,
      cycleSpeechMode,
      unitsFor,
      subscribeProgress,
      progressFor,
      unitDurationsFor,
      onJumpToUnit,
      onNextUnit,
      onPrevUnit,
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
      cycleSpeechMode,
      heardFor,
      isSessionOpen,
      lastSpokenSessionId,
      oldestUnheardArrival,
      onJumpToUnit,
      onNewestAnswer,
      onNext,
      onNextUnit,
      onPause,
      onPrevUnit,
      onPrevious,
      onResume,
      onSeekBackward,
      onSpeak,
      onStop,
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
