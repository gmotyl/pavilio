/**
 * The run region of the speech-host machine: runs, how they end, the end of
 * the voice, and superseding a held run.
 *
 * ## Why a run has an outcome
 *
 * The player's `play()` resolves the same way for every ending: the last unit
 * finished, another cell barged in, the user hit stop, the browser refused, the
 * synthesizer gave up. Only some of them mean the answer was heard. So the
 * outcome is not read off the promise: a run starts `pending`, whoever ends it
 * early stamps it, and only a run still `pending` when its playback settles is
 * a natural end: it reached the last unit of its part. The user's Stop, `done`,
 * is heard too, at the press. Every other ending leaves the cell `ready`. Those
 * stamps stay distinct although they share a destination, to show that the
 * endings were told apart deliberately. A seek that restarts the voice inside
 * the player is no ending: the run goes on.
 */
import type { RunPart, UnitRange } from "./runPart";
import { takenOver, withoutCut, withoutWaiting } from "./speechHostAutoplay";
import type { Facts, HostView, StepHandlers, StepResult } from "./speechHostMachine";
import type { SpeechRunEvent } from "./speechHostTypes";
import type { SpeechPlaybackError } from "./useSpeechPlayer";

/**
 * How a playback ended; `pending` until something ends it early. `failed` is
 * the run the synthesizer killed, `refused` the one the browser declined, and
 * `done` the one the user ended with Stop, whose answer is already marked heard.
 */
export type RunOutcome = "pending" | "superseded" | "stopped" | "refused" | "failed" | "done";

interface Run {
  readonly runId: number;
  readonly sessionId: string;
  /**
   * The utterance being spoken. It tells a pause on the cell's current answer
   * from a pause on one that a newer answer has replaced.
   */
  readonly utteranceId: string;
  /** What it was started for: a unit step goes on with the same part. */
  readonly part: RunPart;
  /** The units it speaks, fixed at its start: its last unit is `range.to - 1`. */
  readonly range: UnitRange;
  readonly outcome: RunOutcome;
}

export interface RunFacts {
  /**
   * The run holding the element, paused or not, until its playback settles.
   * One slot, so a new run replaces the old one: that is what supersedes it.
   */
  readonly current: Run | null;
  /** The id given to the newest run; ids only count up. */
  readonly lastRunId: number;
  /** The voice's end is still to be reported: the autoplay queue has its turn first. */
  readonly endPending: boolean;
  /** The cell last seen paused. */
  readonly heldSessionId: string | null;
  /**
   * The utterances that have had a run, by a start or by autoplay, whatever the
   * part, each with its cell. A run the browser refused or that failed is taken
   * back: its answer is still unheard. Never stored, so a reload forgets them,
   * as it does the queue, and an answer its cell's queue has let go of is
   * forgotten with it ({@link withoutUnqueuedRuns}): the record cannot outgrow
   * what the channel's queues hold.
   */
  readonly ranIn: ReadonlyMap<string, string>;
}

export type RunEvent =
  /** Speak one part of an utterance, `range` in its prepared units, from `fromUnit`. */
  | {
      type: "playRequested";
      sessionId: string;
      utteranceId: string;
      part: RunPart;
      range: UnitRange;
      fromUnit: number;
    }
  /** The playback started for `runId` is over, whatever ended it. */
  | { type: "runSettled"; runId: number }
  /**
   * A run ended, which moved no queue: what each cell with an answer that had a
   * run ({@link RunFacts.ranIn}) holds now. A cell not listed holds nothing.
   */
  | { type: "runsReleased"; cells: ReadonlyMap<string, { readonly queuedIds: readonly string[] }> }
  | { type: "playbackFailed"; sessionId: string; kind: SpeechPlaybackError["kind"] }
  /** `onlyOwnRun`: leave a run in another cell alone. */
  | { type: "stopRequested"; sessionId: string; onlyOwnRun: boolean }
  /** Stop: the run's answer counts as heard, and the autoplay queue takes its turn. */
  | { type: "doneRequested" }
  /** Close: the run ends unheard, and no queued answer follows it. */
  | { type: "closeRequested" }
  /** The paused cell's queue, whenever the pause or the queue moved. */
  | {
      type: "heldRunChecked";
      pausedSessionId: string | null;
      underId: string | null;
      cursor: number;
      pendingCount: number;
    }
  /** Asked after the autoplay queue had its turn. */
  | { type: "silenceChecked" }
  | { type: "pausedChanged"; pausedSessionId: string | null };

export type RunEffect =
  | {
      type: "startPlayback";
      runId: number;
      sessionId: string;
      utteranceId: string;
      /** The run's range, half-open; `fromUnit` is inside it. */
      from: number;
      to: number;
      fromUnit: number;
    }
  | { type: "stopPlayback" }
  /** The answer was heard: mark it, take the cursor home, and move the queue on from it. */
  | { type: "finishUtterance"; sessionId: string; utteranceId: string }
  /** Named, because a silent step may have moved the cursor off the answer that spoke. */
  | { type: "markHeard"; sessionId: string; utteranceId: string }
  /** `from`: only while that answer is still under the cursor. */
  | {
      type: "moveQueue";
      sessionId: string;
      command: "previous" | "next" | "newest";
      from?: string;
    }
  | { type: "notifyRun"; event: SpeechRunEvent };

export const initialRunFacts: RunFacts = {
  current: null,
  lastRunId: 0,
  endPending: false,
  heldSessionId: null,
  ranIn: new Map(),
};

/** Nothing happened: the very facts handed in, and nothing to run. */
function same(facts: Facts): StepResult {
  return { facts, effects: [] };
}

function withRun(facts: Facts, patch: Partial<RunFacts>): Facts {
  return { ...facts, run: { ...facts.run, ...patch } };
}

/**
 * The current run stamped with how it is ending. It stays current until its
 * playback settles, and a later stamp overwrites an earlier one.
 */
function stamp(facts: Facts, run: Run, outcome: RunOutcome): Facts {
  return run.outcome === outcome ? facts : withRun(facts, { current: { ...run, outcome } });
}

/**
 * The facts without the marks of answers their cells' queues have let go of.
 * `cells` is what each cell holds now; a cell left out holds nothing, so
 * whoever raises the release lists every cell in {@link RunFacts.ranIn}. The
 * answer being spoken keeps its mark whatever the queues say.
 */
export function withoutUnqueuedRuns(
  facts: Facts,
  cells: ReadonlyMap<string, { readonly queuedIds: readonly string[] }>,
): Facts {
  const { ranIn, current } = facts.run;
  const kept = [...ranIn].filter(
    ([id, sessionId]) => id === current?.utteranceId || cells.get(sessionId)?.queuedIds.includes(id),
  );
  return kept.length === ranIn.size ? facts : withRun(facts, { ranIn: new Map(kept) });
}

function countEnd(view: HostView): HostView {
  return { ...view, runEnds: view.runEnds + 1 };
}

/** A run is the transport's focus from its start on; a step by hand has been spent. */
function spokenIn(view: HostView, sessionId: string): HostView {
  if (view.lastSpokenSessionId === sessionId && view.steppedSessionId === null) return view;
  return { ...view, lastSpokenSessionId: sessionId, steppedSessionId: null };
}

/** What the settling of a run owes its own cell, by how the run ended. */
function settledEffects({ outcome, sessionId, utteranceId }: Run): StepResult["effects"] {
  if (outcome === "pending") return [{ type: "finishUtterance", sessionId, utteranceId }];
  if (outcome !== "done") return [];
  // `finishUtterance` without its mark, which went out with the Stop. Home first,
  // from a replay or a step back, however deep: an arrival never takes a cursor
  // left in the history, so autoplay would miss it. Then on to the answer waiting
  // behind this one, unless home is another answer, which has not been heard.
  return [
    { type: "moveQueue", sessionId, command: "newest" },
    { type: "moveQueue", sessionId, command: "next", from: utteranceId },
  ];
}

export const runHandlers: StepHandlers<RunEvent> = {
  playRequested(facts, { sessionId, utteranceId, part, range, fromUnit }) {
    if (range.from === range.to) {
      // Defence in depth: the channel never announces an answer that prepares
      // to nothing. One that gets here is marked heard, so the cell does not
      // pulse for ever, and counts as an ended run, so an autoplay queue that
      // reached it is not left waiting for an ending that never comes.
      return {
        facts: { ...facts, view: countEnd(facts.view) },
        effects: [{ type: "markHeard", sessionId, utteranceId }],
      };
    }
    const runId = facts.run.lastRunId + 1;
    return {
      facts: {
        ...takenOver(facts, sessionId, utteranceId),
        run: {
          ...facts.run,
          current: { runId, sessionId, utteranceId, part, range, outcome: "pending" },
          lastRunId: runId,
          // The voice goes on, in this cell: whatever ended before is not an end.
          endPending: false,
          ranIn: new Map(facts.run.ranIn).set(utteranceId, sessionId),
        },
        view: spokenIn(facts.view, sessionId),
      },
      effects: [
        { type: "notifyRun", event: { type: "start", sessionId } },
        {
          type: "startPlayback",
          runId,
          sessionId,
          utteranceId,
          from: range.from,
          to: range.to,
          // Clamped: the index comes off a rendered scrubber, and a stale
          // render can name a unit a newer, shorter utterance does not have.
          // It also puts a start from the top, 0, on the range's first unit.
          fromUnit: Math.min(Math.max(range.from, fromUnit), range.to - 1),
        },
      ],
    };
  },

  runSettled(facts, { runId }) {
    // Whatever the ending, the autoplay queue gets to ask whether it is its turn.
    const view = countEnd(facts.view);
    const { current } = facts.run;
    // Not the current run: a newer one superseded it, and may itself have ended
    // since. Only the run holding the element ends the voice.
    if (current?.runId !== runId) return { facts: { ...facts, view }, effects: [] };
    return {
      facts: { ...withRun(facts, { current: null, endPending: true }), view },
      effects: settledEffects(current),
    };
  },

  runsReleased(facts, { cells }) {
    // The answer a queue let go of while it was being spoken kept its mark
    // through that release, as the current run. Its run is over now.
    return same(withoutUnqueuedRuns(facts, cells));
  },

  playbackFailed(facts, { sessionId, kind }) {
    const { current } = facts.run;
    if (current?.sessionId !== sessionId) return same(facts);
    // Neither kind is a natural end, however much was spoken first: the cell
    // stays `ready`, which keeps inviting the retry. Read off the error's
    // `kind`, never the player's `unlocked`: that says a gesture reached the
    // element, not that playback is permitted, and is never cleared.
    const ranIn = new Map(facts.run.ranIn);
    ranIn.delete(current.utteranceId);
    return same(withRun(stamp(facts, current, kind === "refused" ? "refused" : "failed"), { ranIn }));
  },

  stopRequested(before, { sessionId, onlyOwnRun }) {
    const facts = withoutCut(before, sessionId);
    const { current } = facts.run;
    if (current?.sessionId !== sessionId) {
      // A page left behind by a cell that barged in must not silence that cell.
      return { facts, effects: onlyOwnRun ? [] : [{ type: "stopPlayback" }] };
    }
    // A run the user cut short was not listened to.
    return { facts: stamp(facts, current, "stopped"), effects: [{ type: "stopPlayback" }] };
  },

  doneRequested(facts) {
    const { current } = facts.run;
    // Only a run still going can be done with: one already ending keeps its
    // ending, so a second press, or one after Close, marks nothing.
    if (current?.outcome !== "pending") return same(facts);
    const { sessionId, utteranceId } = current;
    return {
      facts: stamp(facts, current, "done"),
      effects: [{ type: "stopPlayback" }, { type: "markHeard", sessionId, utteranceId }],
    };
  },

  closeRequested(before) {
    // Without a run too: a press between two runs must still keep the next one
    // from starting.
    const facts = withoutWaiting(before);
    const { current } = facts.run;
    if (!current) return same(facts);
    return { facts: stamp(facts, current, "stopped"), effects: [{ type: "stopPlayback" }] };
  },

  heldRunChecked(facts, { pausedSessionId, underId, cursor, pendingCount }) {
    // A paused cell does not hold the next answer hostage. Paused ONLY: a run
    // still speaking is being listened to, and is never cut short by an arrival.
    const { current } = facts.run;
    if (!current || pausedSessionId !== current.sessionId || underId === null) return same(facts);

    if (underId === current.utteranceId) {
      // The answers landed while the cell was still speaking, so the pause
      // releases them: ONE. The guard is the utterance under the cursor, never
      // the pending count alone, because the check comes round again on its own
      // queue move, and would skip every answer up to the newest. The next
      // round finds the cursor moved on, and stops the held run below.
      //
      // TODO(follow-up): a pause taken during a history replay (cursor > 0)
      // releases nothing, so the answers waiting behind the replay sit there
      // until the user presses next twice.
      if (cursor !== 0 || pendingCount === 0) return same(facts);
      return {
        facts,
        effects: [{ type: "moveQueue", sessionId: current.sessionId, command: "next" }],
      };
    }
    // The cell has moved on, and the held run is playing something stale. A
    // held history replay is not: the cursor follows its utterance.
    return { facts: stamp(facts, current, "superseded"), effects: [{ type: "stopPlayback" }] };
  },

  silenceChecked(facts) {
    if (!facts.run.endPending || facts.run.current) return same(facts);
    // A turn is still waiting for its cell to step onto it. Asked again once it did.
    if (facts.autoplay.queue.length > 0) return same(facts);
    return {
      facts: withRun(facts, { endPending: false }),
      effects: [{ type: "notifyRun", event: { type: "end" } }],
    };
  },

  pausedChanged(facts, { pausedSessionId }) {
    const { current, heldSessionId } = facts.run;
    if (pausedSessionId === heldSessionId) return same(facts);
    const next = withRun(facts, { heldSessionId: pausedSessionId });
    if (pausedSessionId !== null) {
      return { facts: next, effects: [{ type: "notifyRun", event: { type: "pause" } }] };
    }
    // A run that ended while held clears the pause too, and that is no resume.
    // The cell is compared and not the run, so playing again in the held cell
    // reports a resume after its start: kept as it was, and pinned by a test.
    const continues = current?.sessionId === heldSessionId && current?.outcome === "pending";
    return {
      facts: next,
      effects: continues ? [{ type: "notifyRun", event: { type: "resume" } }] : [],
    };
  },
};
