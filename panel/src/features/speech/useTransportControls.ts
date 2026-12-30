/**
 * The speech host's presses: play, stop, Stop and Close, hold and continue, the
 * answer steps, the cursor's way home, a segment click, the unit steps, the
 * restart of the unit that speaks and the speech mode.
 *
 * Callbacks only, no effect. What a step does to the queue, the wave and
 * autoplay is decided by the answer-waiting port and `speechHostAutoplay.ts`;
 * this reads the queue around the cursor and reports the press.
 */
import { type RefObject, useCallback, useRef } from "react";
import { isDocSpeechKey } from "./docKey";
import { notePlayPress } from "./playPresses";
import type { Preparations } from "./preparations";
import { partRange, type RunPart, type SpeakUtterance, type UnitRange } from "./runPart";
import type { SpeechHostStore } from "./speechHostStore";
import type { AnswerWaitingPort, SpeechHost } from "./speechHostTypes";
import type { Utterance } from "./types";
import type { SpeechPlayer } from "./useSpeechPlayer";
import type { Channel } from "./useUtteranceChannel";
import { utteranceUnderCursor } from "./utteranceQueue";
import type { VoiceLanguage } from "./voiceLanguage";

type TransportControls = Pick<
  SpeechHost,
  | "cycleSpeechMode"
  | "hadRunFor"
  | "onClose"
  | "onDone"
  | "onJumpToUnit"
  | "onNewestAnswer"
  | "onNext"
  | "onNextUnit"
  | "onPause"
  | "onPrevUnit"
  | "onPrevious"
  | "onRestartUnit"
  | "onResume"
  | "onSpeak"
  | "onStop"
>;

interface TransportControlsInput extends Pick<SpeechHost, "speakDocument"> {
  /** The playhead of a key's run, whichever answer the cell shows. */
  runProgressFor: SpeechHost["progressFor"];
  channel: Channel;
  player: SpeechPlayer;
  store: SpeechHostStore;
  preparations: Preparations;
  languageOf: (utterance: Utterance) => VoiceLanguage | undefined;
  /** The caller's port, mirrored: the presses keep their identity when it changes. */
  answerWaitingRef: RefObject<AnswerWaitingPort>;
  /** Plays one part of the utterance under the cell's cursor, from the part's first unit. */
  speak: (sessionId: string, part: RunPart) => void;
  /** Plays one part of a named utterance in a cell. */
  speakUtterance: SpeakUtterance;
}

export function useTransportControls({
  answerWaitingRef,
  channel,
  languageOf,
  player,
  preparations,
  runProgressFor,
  speak,
  speakDocument,
  speakUtterance,
  store,
}: TransportControlsInput): TransportControls {
  const { cycleSpeechMode: cycleChannelSpeechMode, dispatchQueue, queueFor } = channel;
  // Depended on as methods below, never as `player`, whose identity moves at
  // 4 Hz: see `playhead.ts`.
  const {
    pause: pausePlayback,
    pausedSessionId,
    resume: resumePlayback,
    speakingSessionId,
    unlock,
    voiceRestartUnit,
  } = player;

  const onSpeak = useCallback(
    (sessionId: string, part: RunPart = "body"): void => {
      notePlayPress(sessionId);
      // The click is the gesture the element needs; every later programmatic
      // play rides on it.
      unlock();

      // A run always plays its part from the start, so there is never a part-way
      // point to continue from: a click on a cell that has been heard replays
      // it from the part's first unit. Holding a run part-way is the player's `paused`, and
      // that click reaches `onResume`, never this.
      speak(sessionId, part);
    },
    [speak, unlock],
  );

  const onStop = useCallback(
    (sessionId: string): void => {
      store.dispatch({ type: "stopRequested", sessionId, onlyOwnRun: false });
    },
    [store],
  );

  const onDone = useCallback((): void => store.dispatch({ type: "doneRequested" }), [store]);
  const onClose = useCallback((): void => store.dispatch({ type: "closeRequested" }), [store]);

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

  // The two transport steps. Three surfaces raise them: the row's control, the
  // `Ctrl+Shift+Arrow` chord (`useSpeechKeys`) and the OS media keys
  // (`useMediaSessionTransport`). So the wave step is asked for here, where all
  // three meet, or they would be different transports. The port decides it in the
  // one question, whether or not there is anywhere to go, and marks the press;
  // the machine takes the port's answer and the target, read off the queue
  // before the step moves it.
  const onPrevious = useCallback(
    (sessionId: string): void => {
      const queue = queueFor(sessionId);
      const target = utteranceUnderCursor({ ...queue, cursor: queue.cursor + 1 });
      const step = answerWaitingRef.current.transportBack(sessionId, {
        hasAnswerUnderCursor: utteranceUnderCursor(queue) !== null,
        hasOlderAnswer: target !== null,
      });
      store.dispatch({ type: "steppedBack", sessionId, step, targetId: target?.id ?? null });
    },
    [queueFor, store],
  );

  const onNext = useCallback(
    (sessionId: string): void => {
      const queue = queueFor(sessionId);
      // Out of history, one step towards the newest answer; from the newest,
      // into what is waiting behind it.
      const target =
        queue.cursor > 0
          ? utteranceUnderCursor({ ...queue, cursor: queue.cursor - 1 })
          : (queue.pending[0] ?? null);
      // Onto the wave only with nothing ahead: it sits above the backlog.
      const step = answerWaitingRef.current.transportForward(sessionId, {
        atNewest: queue.cursor === 0,
        pendingEmpty: queue.pending.length === 0,
      });
      store.dispatch({ type: "steppedForward", sessionId, step, targetId: target?.id ?? null });
    },
    [queueFor, store],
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

  const jumpToUnit = useCallback(
    (utterance: Utterance, unitIndex: number, part: RunPart): void => {
      const { sessionId } = utterance;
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
      // 2. It restarts the voice inside the machine's current run, so that
      //    run's part would go on. A jump may ask for another part, which
      //    takes a new run.
      //
      // Going through `speakUtterance` fixes both at once: it knows the
      // utterance, it prepares its units, and the machine supersedes the
      // outgoing run before starting the new one.
      speakUtterance(sessionId, utterance, part, unitIndex);
    },
    [speakUtterance, unlock],
  );
  // From here to the end of the answer, whatever part was playing: the block
  // pressed may lie outside it.
  const onJumpToUnit = useCallback(
    (sessionId: string, unitIndex: number): void => {
      const utterance = utteranceUnderCursor(queueFor(sessionId));
      if (utterance) jumpToUnit(utterance, unitIndex, "whole");
    },
    [jumpToUnit, queueFor],
  );

  /**
   * Step the key's run one unit forward or back, from the unit under the
   * playhead: its part goes on, and past either end of it nothing starts. The
   * run is what is stepped even while the cell shows another of its answers,
   * and its own range and units (`preparations.runUnitsOf`) go on with it,
   * whatever language the utterance would be prepared in by now. A key that is
   * not running steps the utterance under its cursor, from unit 0.
   */
  const stepUnit = useCallback(
    (key: string, delta: 1 | -1): void => {
      const targetIn = ({ from, to }: UnitRange): number | null => {
        const target = (runProgressFor(key)?.unitIndex ?? from) + delta;
        return target < from || target >= to ? null : target;
      };
      const { current: run } = store.facts().run;
      if (run?.sessionId === key) {
        const { utteranceId, part, range } = run;
        const fromUnit = targetIn(range);
        if (fromUnit === null) return;
        notePlayPress(key);
        unlock();
        store.dispatch({ type: "playRequested", sessionId: key, utteranceId, part, range, fromUnit });
        return;
      }
      const utterance = utteranceUnderCursor(queueFor(key));
      if (!utterance) return;
      const target = targetIn(partRange(preparations.prepare(utterance, languageOf(utterance)), "whole"));
      if (target === null) return;
      if (isDocSpeechKey(key)) speakDocument({ key, text: utterance.text, startUnit: target });
      else jumpToUnit(utterance, target, "whole");
    },
    [jumpToUnit, languageOf, preparations, queueFor, runProgressFor, speakDocument, store, unlock],
  );

  /**
   * Start the unit under the playhead of `key`'s run again: the same run's part
   * and units, in the voice in effect now, as a step does. Only where that
   * changes what is heard (`voiceRestartUnit`): not in the voice the run
   * speaks in already, nor for a page's unit in hand, which plays the same
   * audio in any voice. The unit is the player's own, read as of the press:
   * the playhead the steps go by is mirrored a render later, and would name
   * the sentence before. A held run is not started: the restart is owed to it,
   * and its resume pays it if it still changes anything by then. Nothing for a
   * key with no run.
   */
  const restartForVoice = useCallback(
    (key: string): boolean => {
      const { current: run } = store.facts().run;
      const fromUnit = voiceRestartUnit(key);
      if (run?.sessionId !== key || fromUnit === null) return false;
      const { utteranceId, part, range } = run;
      notePlayPress(key);
      unlock();
      store.dispatch({ type: "playRequested", sessionId: key, utteranceId, part, range, fromUnit });
      return true;
    },
    [store, unlock, voiceRestartUnit],
  );
  const restartOwed = useRef<number | null>(null);
  const onRestartUnit = useCallback(
    (key: string): void => {
      if (pausedSessionId === key) restartOwed.current = store.facts().run.current?.runId ?? null;
      else restartForVoice(key);
    },
    [pausedSessionId, restartForVoice, store],
  );

  const onResume = useCallback(
    (sessionId: string): void => {
      if (pausedSessionId !== sessionId) return;
      // To this run alone: a step since has started another, in the voice in effect.
      const owed = restartOwed.current !== null && restartOwed.current === store.facts().run.current?.runId;
      restartOwed.current = null;
      if (owed && restartForVoice(sessionId)) return;
      notePlayPress(sessionId);
      // Deliberately NOT `player.unlock()`: the element is holding the paused
      // unit, so unlocking would play it here rather than through `resume()` —
      // and the gesture was already spent on the click that started the run.
      resumePlayback();
    },
    [pausedSessionId, restartForVoice, resumePlayback, store],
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

  /** Read off the machine's facts, which move with a run and so with the host's value. */
  const hadRunFor = useCallback(
    (sessionId: string): boolean => {
      const under = utteranceUnderCursor(queueFor(sessionId));
      return under !== null && store.facts().run.ranIn.has(under.id);
    },
    [queueFor, store],
  );

  return {
    cycleSpeechMode,
    hadRunFor,
    onClose,
    onDone,
    onJumpToUnit,
    onNewestAnswer,
    onNext,
    onNextUnit,
    onPause,
    onPrevUnit,
    onPrevious,
    onRestartUnit,
    onResume,
    onSpeak,
    onStop,
  };
}
