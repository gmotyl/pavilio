/**
 * The autoplay region of the speech-host machine: which answers speak by
 * themselves, in which order, and what a transport step by hand does.
 *
 * ## Why each cell has a record
 *
 * Autoplay is for answers that ARRIVE while the cell is in it, and nothing in
 * an event says "arrived": the cells report what they are owed now, and an
 * answer a step landed on looks exactly like a new one. So every id autoplay
 * has no further business with is recorded: what the cell held when it entered,
 * what was queued, what a step landed on, what a catch-up recovered, and what
 * came in while the element was locked. What is owed and not recorded arrived.
 * The record says nothing about heard: a silent step leaves the unplayed count
 * alone.
 */
import { dropSession, enqueue, next } from "./autoplayQueue";
import type { QueuedAnswer } from "./autoplayQueue";
import type { RunPart } from "./runPart";
import type { Facts, StepHandlers, StepResult } from "./speechHostMachine";
import type { TransportStep } from "./speechHostTypes";
import { MAX_PENDING, MAX_PREVIOUS } from "./utteranceQueue";

/**
 * How many ids a cell's record keeps. It is only asked about answers the cell's
 * queue holds, which is this many at its widest, so an older id can never be
 * asked about again. Derived, so a deeper history cannot make it too short.
 */
const MAX_RECORDED = MAX_PREVIOUS + 1 + MAX_PENDING;

/** A cell in autoplay, as it is now. */
export interface AutoplayCell {
  readonly sessionId: string;
  /**
   * The answer under the cursor and, while the cursor is on the current one,
   * those waiting behind it, in play order. The backlog is in here so that an
   * answer for the speaking cell takes its turn when it arrives, and not when
   * that cell's own run ends, behind cells that answered later.
   */
  readonly owed: readonly { readonly id: string; readonly at: number }[];
  /** The answer under the cursor. */
  readonly underId: string | null;
  readonly heardIds: ReadonlySet<string>;
}

export interface AutoplayFacts {
  /**
   * The ids autoplay is done with, oldest first, per cell in autoplay: made
   * when the cell enters and dropped when it leaves.
   */
  readonly records: ReadonlyMap<string, ReadonlySet<string>>;
  /** The answers waiting for the element, across every cell, in turn order. */
  readonly queue: readonly QueuedAnswer[];
  /**
   * The answer, per autoplay cell, whose run another cell or a page took the
   * player from. A run that plays out moves its cell's queue on; this one did
   * not, so the answer waiting directly behind it may still have its turn. Over
   * with any press on the cell, a new run in it, or another answer under its
   * cursor. A run that was stopped, held, refused or failed never gets here.
   */
  readonly cut: ReadonlyMap<string, string>;
  /**
   * The answers whose turn Close took away. They stay in their cells' queues,
   * ahead of whatever arrives later, so a later answer's turn walks past them.
   * Every other answer in the way ends the turn, on purpose: it stands behind a
   * run that failed or was stopped. An id is here only while its cell's record
   * holds it, which bounds the set, and until the answer is heard or played.
   */
  readonly dropped: ReadonlySet<string>;
}

export type AutoplayEvent =
  /** The set of cells in autoplay changed. Comes before the turn of that change. */
  | { type: "autoplayCellsChanged"; cells: readonly AutoplayCell[] }
  /**
   * What the cells are owed moved, a run ended, or the element was unlocked.
   * `unlocked`: a gesture has reached the element. `part`: what a run this turn
   * starts will speak.
   */
  | {
      type: "autoplayTurn";
      cells: readonly AutoplayCell[];
      unlocked: boolean;
      part: RunPart;
    }
  /** The catch-up after a reconnect recovered an answer: shown, never spoken (ADR 0017). */
  | { type: "autoplayRecorded"; sessionId: string; utteranceId: string }
  /**
   * A transport press. `step` is the answer-waiting port's answer to it, and
   * `targetId` the answer one place on from the cursor, or null with none there.
   */
  | { type: "steppedBack"; sessionId: string; step: TransportStep; targetId: string | null }
  | { type: "steppedForward"; sessionId: string; step: TransportStep; targetId: string | null };

export type AutoplayEffect =
  /** Prepare the answer and play it. No play press: nobody pressed. */
  | { type: "speak"; sessionId: string; utteranceId: string; part: RunPart }
  /** Spend the press's gesture on the element: the browser's grant to autoplay. */
  | { type: "unlock" };

export const initialAutoplayFacts: AutoplayFacts = {
  records: new Map(),
  queue: [],
  cut: new Map(),
  dropped: new Set(),
};

/** Nothing happened: the very facts handed in, and nothing to run. */
function same(facts: Facts): StepResult {
  return { facts, effects: [] };
}

function withAutoplay(facts: Facts, patch: Partial<AutoplayFacts>): Facts {
  return { ...facts, autoplay: { ...facts.autoplay, ...patch } };
}

/** Ends what a cut run left its cell; the same facts when there was nothing. */
export function withoutCut(facts: Facts, sessionId: string): Facts {
  if (!facts.autoplay.cut.has(sessionId)) return facts;
  const cut = new Map(facts.autoplay.cut);
  cut.delete(sessionId);
  return withAutoplay(facts, { cut });
}

/**
 * No answer has a turn any more. The records stay: they hold every id that was
 * queued, so a dropped answer its cell is still owed never reads as an arrival.
 */
export function withoutWaiting(facts: Facts): Facts {
  const { queue, cut, dropped } = facts.autoplay;
  if (queue.length === 0 && cut.size === 0) return facts;
  return withAutoplay(facts, {
    queue: [],
    cut: new Map(),
    dropped: new Set([...dropped, ...queue.map(({ utteranceId }) => utteranceId)]),
  });
}

/** The dropped answers narrowed to these; the same facts when that is all of them. */
function keepDropped(facts: Facts, keep: (utteranceId: string) => boolean): Facts {
  const { dropped } = facts.autoplay;
  const kept = [...dropped].filter(keep);
  return kept.length === dropped.size ? facts : withAutoplay(facts, { dropped: new Set(kept) });
}

/**
 * Forgets the dropped answers that were heard, that their cell's record let go
 * of, and those of a cell that left autoplay, whose record is gone.
 */
function pruneDropped(facts: Facts, cells: readonly AutoplayCell[]): Facts {
  if (facts.autoplay.dropped.size === 0) return facts;
  const records = [...facts.autoplay.records.values()];
  return keepDropped(
    facts,
    (id) =>
      records.some((record) => record.has(id)) && !cells.some(({ heardIds }) => heardIds.has(id)),
  );
}

/**
 * A run of `utteranceId` starts in `sessionId`: notes the run it cuts short in
 * another cell. An answer that is played is no longer one Close dropped: how
 * this run ends decides about the turn behind it.
 */
export function takenOver(facts: Facts, sessionId: string, utteranceId: string): Facts {
  const { current, heldSessionId } = facts.run;
  const started = keepDropped(withoutCut(facts, sessionId), (id) => id !== utteranceId);
  if (
    !current ||
    current.outcome !== "pending" ||
    current.sessionId === sessionId ||
    current.sessionId === heldSessionId ||
    !facts.autoplay.records.has(current.sessionId)
  ) {
    return started;
  }
  const cut = new Map(started.autoplay.cut).set(current.sessionId, current.utteranceId);
  return withAutoplay(started, { cut });
}

/**
 * The record with `id` at its newest end, the oldest dropped past the bound. An
 * id recorded again moves there too: the answer just landed on is the last one
 * to forget.
 */
function remember(record: ReadonlySet<string>, id: string): ReadonlySet<string> {
  return new Set([...[...record].filter((other) => other !== id), id].slice(-MAX_RECORDED));
}

/** Records for a cell in autoplay; any other has no record, and needs none. */
function recordFor(facts: Facts, sessionId: string, utteranceId: string): Facts {
  const { records } = facts.autoplay;
  const record = records.get(sessionId);
  if (!record) return facts;
  return withAutoplay(facts, {
    records: new Map(records).set(sessionId, remember(record, utteranceId)),
  });
}

/** The transport is on this cell now, wherever the press leads: the idle play stays here. */
function pressed(before: Facts, sessionId: string): Facts {
  const facts = withoutCut(before, sessionId);
  if (facts.view.steppedSessionId === sessionId) return facts;
  return { ...facts, view: { ...facts.view, steppedSessionId: sessionId } };
}

/**
 * The cursor moves, in silence: stepping is how the answers are looked at, and
 * the play control is how one is heard. Recorded, or an autoplay cell would
 * speak what the step landed on. Unlocked all the same, or a tab whose only
 * gesture was stepping would absorb its next answer.
 */
function move(
  facts: Facts,
  sessionId: string,
  command: "previous" | "next",
  targetId: string,
): StepResult {
  return {
    facts: recordFor(facts, sessionId, targetId),
    effects: [{ type: "unlock" }, { type: "moveQueue", sessionId, command }],
  };
}

/** Queues the arrivals, oldest first across the cells, and records them. */
function takeArrivals(facts: Facts, cells: readonly AutoplayCell[], unlocked: boolean): Facts {
  const records = new Map(facts.autoplay.records);
  const owedIds = new Set<string>();
  const arrived: { at: number; answer: QueuedAnswer }[] = [];
  for (const { sessionId, owed } of cells) {
    let record = records.get(sessionId);
    if (!record) continue;
    for (const { id, at } of owed) {
      owedIds.add(id);
      if (record.has(id)) continue;
      record = remember(record, id);
      records.set(sessionId, record);
      arrived.push({ at, answer: { sessionId, utteranceId: id } });
    }
  }
  if (arrived.length === 0) return facts;
  // Recorded and not queued: the browser would refuse, and a tab that has just
  // loaded the stored answers must not start talking on its own.
  if (!unlocked) return withAutoplay(facts, { records });

  // Stable, so answers that share a stamp keep the order they were found in.
  arrived.sort((left, right) => left.at - right.at);
  const isOwed = (queued: QueuedAnswer): boolean => owedIds.has(queued.utteranceId);
  const queue = arrived.reduce(
    (waiting, { answer }) => enqueue(waiting, answer, isOwed),
    facts.autoplay.queue,
  );
  return withAutoplay(facts, { records, queue });
}

/** Forgets each cut answer that is no longer under its cell's cursor. */
function pruneCut(facts: Facts, cells: readonly AutoplayCell[]): Facts {
  const moved = cells.filter(({ sessionId, underId }) => {
    const id = facts.autoplay.cut.get(sessionId);
    return id !== undefined && id !== underId;
  });
  return moved.reduce((now, { sessionId }) => withoutCut(now, sessionId), facts);
}

export const autoplayHandlers: StepHandlers<AutoplayEvent> = {
  autoplayCellsChanged(facts, { cells }) {
    const before = facts.autoplay;
    const entering = cells.filter(({ sessionId }) => !before.records.has(sessionId));
    const inAutoplay = new Set(cells.map(({ sessionId }) => sessionId));
    const leaving = [...before.records.keys()].filter((id) => !inAutoplay.has(id));
    if (entering.length === 0 && leaving.length === 0) return same(facts);

    const records = new Map(before.records);
    // Entering does not speak what already sits in the cell.
    for (const { sessionId, owed } of entering) {
      records.set(sessionId, new Set(owed.map(({ id }) => id)));
    }
    for (const sessionId of leaving) records.delete(sessionId);
    const stayed = leaving.reduce(withoutCut, facts);
    // A leaving cell's answers stay unheard, waiting for a click like any other cell's.
    const queue = leaving.reduce(dropSession, before.queue);
    return same(pruneDropped(withAutoplay(stayed, { records, queue }), cells));
  },

  autoplayTurn(facts, { cells, unlocked, part }) {
    const taken = pruneDropped(takeArrivals(pruneCut(facts, cells), cells, unlocked), cells);
    // Turns are given between runs only. A paused run is still a run, and so is
    // a manual play: it barges in, and the queue goes on after its end.
    if (taken.run.current) return same(taken);

    const { queue: waiting, cut, dropped } = taken.autoplay;
    const { turn, queue } = next(waiting, ({ sessionId, utteranceId }) => {
      // Dropped, as a locked arrival is: the browser would refuse it.
      if (!unlocked) return false;
      const cell = cells.find((other) => other.sessionId === sessionId);
      if (!cell || cell.heardIds.has(utteranceId)) return false;
      if (cell.underId === utteranceId) return true;
      // `owed` goes past the cursor only on the cell's current answer. The turn
      // may step over the cut answer under the cursor and over dropped ones.
      const place = cell.owed.findIndex(({ id }) => id === utteranceId);
      if (place < 1) return false;
      const ahead = cell.owed.slice(0, place);
      if (!ahead.every(({ id }) => dropped.has(id) || id === cut.get(sessionId))) return false;
      // A cut answer played by hand before its own turn still has that turn.
      return !waiting.some((queued) => queued.utteranceId === cell.underId);
    });
    const after = queue === waiting ? taken : withAutoplay(taken, { queue });
    if (!turn) return same(after);
    const { sessionId, utteranceId } = turn;
    const underId = cells.find((cell) => cell.sessionId === sessionId)?.underId;
    if (underId === utteranceId) {
      return { facts: after, effects: [{ type: "speak", ...turn, part }] };
    }
    // The step first, and the answer keeps the head of the queue until it is under
    // the cursor: one that arrived meanwhile takes the cursor, and this turn with it.
    return {
      facts: withoutCut(withAutoplay(after, { queue: [turn, ...queue] }), sessionId),
      effects: [{ type: "moveQueue", sessionId, command: "next", from: underId ?? undefined }],
    };
  },

  // Never touches the view: the channel's catch-up reports it, and recording
  // must not re-render the grid.
  autoplayRecorded(facts, { sessionId, utteranceId }) {
    return same(recordFor(facts, sessionId, utteranceId));
  },

  steppedBack(facts, { sessionId, step, targetId }) {
    const stepped = pressed(facts, sessionId);
    // Off the wave and onto the answer under the cursor: nothing to move, but the
    // gesture is spent all the same.
    if (step === "offWave") return { facts: stepped, effects: [{ type: "unlock" }] };
    if (step === "none" || targetId === null) return same(stepped);
    return move(stepped, sessionId, "previous", targetId);
  },

  steppedForward(facts, { sessionId, step, targetId }) {
    const stepped = pressed(facts, sessionId);
    if (step === "ontoWave") return { facts: stepped, effects: [{ type: "unlock" }] };
    // Only the target says whether there is anywhere to go: `none` is the
    // port's answer to a backward press.
    if (targetId === null) return same(stepped);
    return move(stepped, sessionId, "next", targetId);
  },
};
