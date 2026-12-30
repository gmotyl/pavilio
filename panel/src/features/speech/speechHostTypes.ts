/**
 * The public types of the speech host (`useSpeechHost.ts`), which re-exports
 * every one of them.
 */
import type { GridSpeech, Utterance } from "./types";
import type { MediaSessionTransportTarget } from "./useMediaSessionTransport";
import type { VoiceLanguage } from "./voiceLanguage";

/**
 * Page speech: an open markdown page spoken through this host, keyed by its
 * `doc:` key (`docKey.ts`). The page's utterance is built here, in the
 * browser, and landed locally — no answer alert, no notification, nothing to
 * the server — then spoken exactly as a click on a cell would speak it.
 */
export interface PageSpeech {
  /**
   * Lands the page's text — its markdown source minus any leading frontmatter
   * (`pageSpeechText`) — as its key's one utterance (id = that text's hash)
   * and starts it: unit 0 is asked for at once, the key is preparing until it
   * is in hand, and whatever else was speaking is barged in on.
   *
   * `startUnit` starts the run there instead of at unit 0 — the ▶ on a page
   * block. Clamped into the page's units (a non-number reads as 0), as a
   * segment click is. With the page already playing it is a jump: the same
   * utterance restarts at that unit, as a segment click restarts it.
   */
  speakDocument(input: { key: string; text: string; startUnit?: number }): void;
  /**
   * Stops the page's run, if it holds the element, and forgets the page. A run
   * that ends any other way — the player's Stop or Close, the end of the text,
   * another cell or page taking the voice — forgets its page just the same.
   */
  stopDocument(key: string): void;
}

/**
 * The readings {@link GridSpeech} has under the same names, of the answer a
 * key's run SPEAKS. The grid's are of the answer the cell shows, and an answer
 * step moves that one without stopping the voice. Empty for a key with no run.
 */
export type RunReadings = Pick<
  GridSpeech,
  "progressFor" | "runRangeFor" | "unitDurationsFor" | "unitsFor"
>;

/**
 * What the host adds to {@link GridSpeech}: which cells are still *getting*
 * their audio, and the run-level readings the OS transport needs. The
 * grid-facing contract in `./types` stays as it is — it is consumed by
 * hand-built stubs all over the terminal suites — so the extra channels live
 * here, on the host's own return type.
 *
 * The transport members make this a structural {@link MediaSessionTransportTarget},
 * which is how `SpeechHostProvider` can hand the host straight to
 * `useMediaSessionTransport`. They are deliberately NOT on `GridSpeech`:
 * no cell surface may act on another cell's run, and only the one document-wide
 * transport has any business asking which cell that is.
 */
export interface SpeechHost extends GridSpeech, MediaSessionTransportTarget, PageSpeech {
  /**
   * Sessions whose current utterance's first unit is still being synthesized.
   * A cell in here is **preparing** — the red "blocked on synthesis" — and one
   * that is not, but has an utterance, is **ready**: its audio is in hand, so a
   * click starts speaking with no wait.
   *
   * This is NOT the player's `waitingForSynthesis`. That one reports a *running*
   * playback blocked on its next unit; this one reports a cell that has not
   * been clicked at all. The two are different waits, on different sides of the
   * click, and the control paints them the same red only because the user's
   * question — "is the audio here yet?" — has the same answer.
   */
  preparingSessionIds: ReadonlySet<string>;
  /** What the speech player draws; {@link GridSpeech.subscribeProgress} notifies on it too. */
  runReadings: RunReadings;
  /**
   * Start the unit under the playhead of `key`'s run again, in the voice in
   * effect now: the rail's voice pick. Only where the voice changes what is
   * heard: not in the run's own voice, nor for a page's unit in hand. A held run
   * stays held and starts the unit again when it is resumed. Nothing for a key
   * with no run.
   */
  onRestartUnit: (key: string) => void;
}

export interface SpeechHostOptions {
  /**
   * Every speakable answer the channel takes up; `recovered` for one read off
   * `/latest` rather than a live frame. See `UtteranceChannelOptions.onAnswer`.
   */
  onAnswer?: (utterance: Utterance, recovered: boolean) => void;
  /**
   * False for a session the panel knows has closed. The channel never forgets a
   * session, so this is the only way the idle transport learns a cell is gone.
   * Absent: every session counts as open.
   */
  isSessionOpen?: (sessionId: string) => boolean;
  /**
   * Told when the voice starts, is held, continues or falls silent — whichever
   * cell it is in and whoever started it. See {@link SpeechRunEvent}.
   */
  onRunChange?: (event: SpeechRunEvent) => void;
  /**
   * Told of every page the host forgets: its run ended, however it ended, or
   * `stopDocument` named it. Its syntheses are called off and its preparation
   * is gone by then; before the `onRunChange` of the event that ended the run.
   */
  onPageForgotten?: (key: string) => void;
  /**
   * The voice a session speaks with. One port for the player's runs and the
   * host's warms and preloads alike: the synthesis cache keys on voice + text,
   * so a warm in any other voice is a synthesis the click never finds.
   */
  voiceFor: (sessionId: string) => string;
  /** The project a session belongs to, for its playback rate; see `SpeechPlayerOptions.projectFor`. */
  projectFor?: (sessionId: string) => string | null | undefined;
  /**
   * The voice language of a session or page key: the language its text is
   * prepared in (placeholders and every unit's `lang`). Read at preparation
   * time, so a voice change reaches the next preparation and leaves an
   * utterance already prepared as it was. Nothing is detected from the text.
   *
   * `undefined` when the language is not known yet — a session the panel
   * cannot place in its project until the session list loads. Such an
   * utterance is prepared provisionally, in English, and that preparation is
   * never kept: the next read asks the port again, and the first one it
   * answers is the one kept.
   */
  languageFor: (sessionId: string) => VoiceLanguage | undefined;
  /**
   * The cell's answer-waiting state: the hold on the text and the wave. See
   * {@link AnswerWaitingPort}.
   */
  answerWaiting: AnswerWaitingPort;
  /**
   * The cell being looked at — focused and on screen in a visible tab — or
   * null. Its preloads go ahead of every other cell's: those still queued are
   * requested again on `warm`, which joins each flight and promotes the queued
   * job (design D6). Absent: no cell is looked at.
   */
  lookedAtSessionId?: string | null;
}

/**
 * What the host reads off a cell's wait for an answer — structurally the
 * terminal's `AnswerWaitingSnapshot`, restated here so speech imports nothing
 * from the terminal.
 */
interface AnswerWaitingView {
  /** The pane's body has handed over to the waiting state. */
  readonly waiting: boolean;
  /** A reply to a draft this cell sent is still expected. */
  readonly pending: boolean;
}

/**
 * What a transport press did about the wave — structurally the terminal's
 * `WaveStep`, restated here for the same reason as {@link AnswerWaitingView}.
 *
 * - `offWave` — a backward press landed on the answer under the cursor: the
 *   cursor stays, and the hold is taken.
 * - `ontoWave` — a forward press landed back on the wave: the cursor stays,
 *   and the hold is spent.
 * - `moved` — the press is the cursor's to move, if there is anywhere to go.
 * - `none` — a backward press with nothing behind the cursor.
 */
export type TransportStep = "offWave" | "ontoWave" | "moved" | "none";

/**
 * The answer-waiting store, as the host reaches it. The store lives with the
 * terminal because the wave is the CELL's state, not the voice's, and the
 * wave-step DECISION lives with it: the host reports a press with what only it
 * knows — the queue around the cursor — and acts on the answer. Every transport
 * surface still funnels through `onPrevious` / `onNext`, so they all take it.
 *
 * Both steps mark the transport and take or spend the hold themselves; the
 * host only moves the cursor. A session the store has no entry for answers
 * `none` going back without an older answer, and `moved` going forward.
 */
export interface AnswerWaitingPort {
  /** Play/pause: a press that moves no cursor, and only marks the transport. */
  transport(sessionId: string): void;
  transportBack(
    sessionId: string,
    press: { hasAnswerUnderCursor: boolean; hasOlderAnswer: boolean },
  ): TransportStep;
  transportForward(
    sessionId: string,
    press: { atNewest: boolean; pendingEmpty: boolean },
  ): TransportStep;
  snapshot(sessionId: string): AnswerWaitingView;
}

/**
 * What the voice is doing, for whatever has to follow it around the panel.
 *
 * - `start` — a run started in `sessionId`, manual or autoplay. A barge-in is a
 *   `start` with no `end` before it: the run it replaced is not the voice any
 *   more, but the voice did not stop.
 * - `pause` / `resume` — the run was held, and continues.
 * - `end` — the voice fell silent, however the run ended: played out, stopped,
 *   refused, failed. Reported only once the autoplay queue has had its turn, so
 *   a queued answer that starts straight after is a `start` without an `end`
 *   in between — what follows the voice can update in place rather than leave
 *   and come back.
 */
export type SpeechRunEvent =
  | { type: "start"; sessionId: string }
  | { type: "pause" }
  | { type: "resume" }
  | { type: "end" };
