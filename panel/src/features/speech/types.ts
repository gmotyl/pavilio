/**
 * The shapes several modules agree on. Kept in one place because the server
 * route, the utterance channel, the preparation stage and the player all have to
 * mean the same thing by "utterance" and "unit".
 *
 * It also owns the **grid-facing** contract — {@link CellSpeechState} and
 * {@link GridSpeech} — and that is the whole reason the terminal feature may
 * name it. The two shapes used to be declared where they were consumed
 * (`features/terminal/TerminalLayoutGrid.tsx`), which made the two features
 * import each other: type-only, so it erased at build, but a cycle all the same,
 * and a contract owned by its consumer rather than by the feature that
 * implements it. Declaring both here makes the dependency run one way —
 * `terminal → speech/types`, `speech/* → speech/types` — and nothing under
 * `features/speech/` imports `features/terminal/` any more.
 */
import type { RunPart, UnitRange } from "./runPart";
import type { SpeechProgress } from "./useSpeechPlayer";
import type { UtteranceQueue } from "./utteranceQueue";

/**
 * A cell's speech mode, per browser:
 *
 * - `off`      — nothing happens on its own; the default for every cell.
 * - `armed`    — speaks only when asked (later tasks preload it).
 * - `autoplay` — armed, and speaks what arrives on its own. Not exclusive:
 *                any number of cells may be in autoplay at once.
 */
export type SpeechMode = "off" | "armed" | "autoplay";

/**
 * What a cell's speech control shows. Seven states, feeding **two independent
 * channels** on the control: colour says where the audio is, icon says what a
 * click does. Keeping them independent is the requirement, which is why
 * `speaking` and `stalled` are two states rather than one plus a flag — they
 * differ in colour and share an icon — and why `preparing` and `stalled` share
 * a colour while differing in everything else.
 *
 * - `empty`     — nothing has arrived. Muted and inert; a click does nothing.
 * - `preparing` — the utterance is here, its first unit is still synthesizing.
 *                 Red, and **inert**: there is nothing yet for a click to start.
 * - `ready`     — the first unit is in the synthesis cache. Green, and green
 *                 carries the promise: a click starts with no wait. The Speech
 *                 row's Play start alone is green only until the answer's run.
 * - `speaking`  — a live run, making sound.
 * - `stalled`   — a live run blocked on synthesis, whether on its first unit or
 *                 on a mid-response underrun. Red, because more is still
 *                 coming, while the icon stays the pause icon: the run is
 *                 still the user's to hold.
 * - `paused`    — a run the user is holding. Outranks `speaking`, because the
 *                 player keeps naming a paused run as the speaking one: a
 *                 pause suspends the element rather than ending the ladder.
 * - `heard`     — a run **reached the end of its part, or the user pressed
 *                 Stop** (`onDone`), and nothing else. A barge-in, a pause,
 *                 Close, a silence through `onStop` and a systemic synthesis
 *                 failure all leave the cell `ready`, because something in it
 *                 has still not been listened to.
 *
 * `heard` is a flag, never a deletion, so the utterance stays retrievable and a
 * click replays it. A session with nothing speakable in it is `empty` whatever
 * the player or the host says about it.
 */
export type CellSpeechState =
  | "empty"
  | "preparing"
  | "ready"
  | "speaking"
  | "stalled"
  | "paused"
  | "heard";

/**
 * The cell header's speech wiring, hoisted so one channel and one player serve
 * the whole panel. Supplied by `useSpeechHost`, which is where
 * `useUtteranceChannel` and `useSpeechPlayer` meet, and read by the terminal
 * surfaces through `SpeechHostProvider`.
 *
 * **Required** wherever it is passed, and deliberately so: when it was optional
 * a surface that forgot it left every cell `empty`, every callback a no-op, and
 * the whole suite green. The type is only half the guard — vitest transpiles
 * without typechecking — so `features/speech/__tests__/autoplay.integration.test.tsx`
 * mounts the real surfaces and reads the header attributes.
 */
// The queue's shape is declared where the reducer that owns it lives; the
// import is type-only, so the cycle it closes with `utteranceQueue.ts` erases.
export interface GridSpeech {
  stateFor: (sessionId: string) => CellSpeechState;
  /**
   * The cell's queue: up to five steps of history, the utterance the transport
   * is on, and the answers waiting behind it. Every cell has one, including a
   * cell nothing has ever arrived for — the transport renders before any
   * arrival, so this never hands back `undefined`.
   *
   * Which of those three the transport is actually on is the queue's `cursor`,
   * a number rather than a flag: `0` means the utterance in `current`, and `n`
   * greater than zero means `previous[n - 1]`, the nth answer back. A surface
   * that needs the utterance itself should ask `utteranceUnderCursor` for it
   * rather than re-deriving that indexing, which is the queue's business and
   * not the caller's.
   */
  queueFor: (sessionId: string) => UtteranceQueue;
  /**
   * The ids of this cell's answers that are heard: a run played its part to
   * the end, or the user pressed Stop.
   *
   * Per UTTERANCE and not per session, deliberately: a cell can hold a heard
   * answer in its history and an unheard one under the cursor at the same
   * time, which is the whole reason the pane can say how many answers are
   * still unplayed. That count is a derivation over this set and the queue —
   * see `unreadAnswers.ts` — never a tally kept beside them.
   *
   * Narrowed to what the queue can still reach, like the queue itself: an
   * answer that fell off the far end of the history is gone from here too,
   * because a count that promised a step the transport cannot take would be
   * worse than no count. Empty for a cell that has played nothing.
   */
  heardFor: (sessionId: string) => ReadonlySet<string>;
  /**
   * The cell's speech mode in this browser — `off` for a session that has none,
   * including one this browser has never seen. Several cells may share a mode;
   * nothing about `autoplay` is exclusive.
   */
  speechModeOf: (sessionId: string) => SpeechMode;
  /**
   * Speak one part of the cell's utterance from the part's first unit — or
   * replay a heard one. An omitted part means `body`, the Answer body.
   */
  onSpeak: (sessionId: string, part?: RunPart) => void;
  /**
   * Hold the live run at its current position. The run is not torn down and the
   * cell is NOT marked heard: it never reached its last unit.
   */
  onPause: (sessionId: string) => void;
  /**
   * Let a held run go on from where it was suspended, rather than restarting
   * the unit — which is what `onSpeak` would do.
   */
  onResume: (sessionId: string) => void;
  /**
   * Tear the run down. It does NOT mark the session heard: a run the user cut
   * short never reached its last unit, so the cell falls back to `ready`.
   *
   * No control raises this: it is the panel's programmatic "stop talking", for
   * a page being closed. The user's own endings are the two below.
   */
  onStop: (sessionId: string) => void;
  /**
   * Stop: done with this answer. The current run ends, its answer counts as
   * heard, and the autoplay queue takes its turn as after a natural end. Names
   * no cell, because the panel has one run at most; without one it does nothing.
   */
  onDone: () => void;
  /**
   * Close: the current run ends and the autoplay queue is emptied. Nothing is
   * marked heard, and every cell keeps its speech mode.
   */
  onClose: () => void;
  /**
   * Step the transport back onto the answer before the one the cursor is on,
   * and play it from its first unit. The history is five answers deep, so this
   * is a walk rather than a single toggle: each press moves the cursor one
   * answer further back, and a listener a busy run overtook can read the whole
   * backlog rather than only the answer immediately behind them. A press with
   * nothing left behind the cursor — an empty cell, or one already parked on
   * the oldest answer still held — does nothing at all.
   */
  onPrevious: (sessionId: string) => void;
  /**
   * Step forward: back out of history if the cursor is in it, otherwise on into
   * the oldest answer waiting. Nothing ahead, nothing happens.
   */
  onNext: (sessionId: string) => void;
  /**
   * Put the cell's cursor back on the newest answer it holds, **without
   * speaking**.
   *
   * Raised by the pane's surface when an answer landing released the hold it
   * had on the text — see the `newestAnswer` event in
   * `features/terminal/answerWaiting.ts`. That module owns the hold and never
   * reaches for a cursor; this is the other half of the same event, and the two
   * meet on the bar rather than inside either of them.
   *
   * It is a BODY move, not a transport press: the voice goes on reading
   * whatever it was reading, and the answer the cursor lands on is played only
   * if somebody presses play. Neither {@link GridSpeech.onNext} nor
   * {@link GridSpeech.onSpeak} can stand in for it — the first steps ONE place
   * and speaks what it steps onto, which from two answers back lands somewhere
   * else entirely and cuts off the sentence the listener is in the middle of
   * hearing.
   */
  onNewestAnswer: (sessionId: string) => void;
  /**
   * Move the cell one step round `off → armed → autoplay → off`, persisted per
   * browser. A click, so it is also the gesture autoplay will need.
   */
  cycleSpeechMode: (sessionId: string) => void;
  /**
   * The speech units of the utterance the cell's transport is on — the
   * scrubber's segments, one each. Non-empty from the moment an utterance
   * ARRIVES: preparation is pure text work and costs no synthesis, which is
   * what lets the bar draw the whole response before any of it is in hand.
   * Empty for a cell nothing has ever arrived for.
   */
  unitsFor: (sessionId: string) => readonly SpeechUnit[];
  /** Whether the utterance the cell's transport is on has an 80/20 section. */
  hasSectionFor: (sessionId: string) => boolean;
  /** Whether the utterance the cell's transport is on has had a run: see `RunFacts.ranUtteranceIds`. */
  hadRunFor: (sessionId: string) => boolean;
  /**
   * Subscribe to the playhead. This — rather than a `progress` FIELD — is why
   * the scrubber does not cost the grid a re-render four times a second.
   *
   * `progress` moves on every `timeupdate`, roughly 4 Hz. Put on this object it
   * would change the host's identity at that rate, and every cell in the panel
   * would re-render for the one cell that is speaking. So the playhead is an
   * external store instead: this object stays stable, every bar reads its own
   * snapshot through `useSyncExternalStore`, and a bar whose snapshot did not
   * change — every cell except the speaking one, whose snapshot is the shared
   * `null` — is not re-rendered at all.
   *
   * Notifies on {@link GridSpeech.progressFor} AND
   * {@link GridSpeech.unitDurationsFor}: they are two readings of the same run.
   *
   * Both of those are read as store snapshots, so both MUST return a
   * referentially stable value between notifications — a fresh `new Map()` or a
   * fresh object per call is an infinite render loop, not a slow render. That
   * is why "nothing here" is a shared constant everywhere it is produced.
   */
  subscribeProgress: (listener: () => void) => () => void;
  /**
   * Where the one run is, *if it is this cell's*. Null everywhere else — the
   * panel has a single `<audio>` element, so at most one cell is ever running,
   * and a bar that read the global progress would paint every other cell's
   * scrubber with a position belonging to a different answer.
   *
   * A playhead, never a timeline: it is null again the moment a run ends, while
   * {@link GridSpeech.unitDurationsFor} keeps the measurements. Anything the
   * bar must still draw after the audio stops belongs to that one, not to this.
   *
   * `unitIndex` indexes {@link GridSpeech.unitsFor}. A run keeps the split it
   * started with, so it is null too while the cell shows another split and no
   * unit of it is surely the one spoken.
   */
  progressFor: (sessionId: string) => SpeechProgress | null;
  /**
   * The units the cell's run speaks — a run may speak one part of the answer —
   * as indices into the split the run started with, which may not be the one in
   * {@link GridSpeech.unitsFor}. Null exactly when the cell has no run to
   * report; the cell then stands for its whole answer. A store snapshot, like
   * the two beside it.
   */
  runRangeFor: (sessionId: string) => UnitRange | null;
  /**
   * Real per-unit durations of the utterance this cell last ran, by index. It
   * is what corrects a segment's width from the `SpeechUnit.chars` estimate to
   * the truth, one unit at a time, so the bar sharpens as the synthesis ladder
   * climbs rather than lying and then jumping.
   *
   * Outlives the run, deliberately: a finished utterance still has a timeline,
   * and a scrubber that collapsed back to character estimates the moment the
   * audio stopped would throw away everything it had just learned. Empty for
   * every cell but the one the player last ran.
   */
  unitDurationsFor: (sessionId: string) => ReadonlyMap<number, number>;
  /**
   * Start the cell's current utterance at `unitIndex` — a segment click.
   *
   * Deliberately NOT `SpeechPlayer.jumpToUnit`: that one is a no-op for a cell
   * that has never spoken in this tab, because the player learns a session's
   * units from `play` and from nothing else, while the scrubber's segments
   * exist from the moment the utterance arrives. The host owns the utterance
   * and its prepared units, so the jump goes through its own speak path and a
   * segment click on an unplayed cell makes a sound like any other.
   */
  onJumpToUnit: (sessionId: string, unitIndex: number) => void;
  /**
   * Step the key's run one unit forward / back from the unit under the playhead
   * (the utterance under the cursor, from unit 0, when it is not running). `key` is a session id or a `doc:`
   * key. Plays from any state; clamped at the ends, where nothing starts.
   */
  onNextUnit: (key: string) => void;
  onPrevUnit: (key: string) => void;
}

/** One finished agent response, as the server hands it to the browser. */
export interface Utterance {
  /** Server-assigned; changes on every new utterance. */
  id: string;
  /** `PAVILIO_TERMINAL_ID` — the cell the response belongs to. */
  sessionId: string;
  /** Raw response markdown, exactly as the agent emitted it. */
  text: string;
  /** Epoch ms, server-assigned. */
  at: number;
}

/**
 * One chunk of speakable text: prepared and ready to hand to synthesis as-is
 * (anytts applies the Pronunciation map there, from `lang`). Chunking is what makes playback start fast — the player
 * awaits only the first unit — so a unit is sized to be spoken, not to be read.
 */
export interface SpeechUnit {
  /** Exactly what is handed to synthesis. */
  text: string;
  /** `text.length`. */
  chars: number;
  /**
   * The same unit before markers and sentinels — what the answer pane matches
   * against the rendered markdown: the whole block `text` was spoken from, so
   * every sentence of a block shares it.
   */
  source: string;
  /**
   * The language `text` was prepared in, handed to synthesis as `lang`. Absent
   * only on a unit built by hand: synthesis then gets no `lang`, so nothing is
   * respelled.
   */
  lang?: "pl" | "en";
  /**
   * The index of the block this unit was spoken from — no unit spans two
   * blocks. Every unit `prepare` returns carries it, a page's and an answer's
   * alike; it is absent only on a unit built by hand. Counts the blocks that
   * produce a unit, from 0, so the first unit of block `b` is the first unit
   * with `block === b`. See `prepareBlocks` in `prepare.ts`.
   */
  block?: number;
  /**
   * How many `80/20` headings the voice skips between the unit before and this
   * one; absent for none. They are rendered but have no unit, so matching blocks
   * to units has to count them.
   */
  skippedBefore?: number;
}

/**
 * One response, turned into something speakable. `units` is the whole response,
 * and a run plays it all or one part of it (`runPart.ts`), to that part's end:
 * nothing caps the spoken length.
 *
 * `language` is the language the response was prepared in — every unit's
 * `lang`. It is the voice language, handed *to* preparation rather than
 * detected from this one response (see `prepare.ts`), so it is reported back
 * to make it visible.
 */
export interface PreparedSpeech {
  /** May be empty — an utterance with nothing to say. */
  units: SpeechUnit[];
  language: "pl" | "en";
  /** Index of the first unit under the 80/20 heading, itself never a unit; null when the answer has no section. */
  sectionStart: number | null;
}
