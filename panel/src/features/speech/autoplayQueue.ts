/**
 * The panel's **autoplay queue**: the answers autoplay cells are owed, in the
 * order they arrived, across every cell in the grid.
 *
 * One `<audio>` element speaks for the whole panel, so two autoplay cells that
 * answer at once cannot both be heard now. Before this queue the host spoke the
 * last one it found and silently dropped the rest — and an arrival on one
 * autoplay cell cut another off mid-answer. Now an arrival that cannot be
 * spoken yet waits here, and the host takes the oldest one still worth speaking
 * whenever a run ends.
 *
 * What is NOT in here: the per-cell `UtteranceQueue` (`utteranceQueue.ts`),
 * which is one cell's history and backlog and drives that cell's transport.
 * This queue only orders turns BETWEEN runs; it never moves a cell's cursor.
 *
 * Pure and React-free on purpose, so the ordering rules are testable on their
 * own. Whether an entry is still worth speaking takes the cell's cursor, its
 * heard set and its mode, so `next` is handed a predicate rather than reading
 * any of that itself.
 *
 * Functions over a read-only list, in turn order: the list handed in is never
 * written to, and comes back as it is when nothing changed.
 */

export interface QueuedAnswer {
  readonly sessionId: string;
  readonly utteranceId: string;
}

/**
 * Appends an answer. A second entry for an utterance already queued is
 * ignored. With `isOwed`, an entry of the SAME cell that the cell no longer
 * owes — a newer answer replaced it under an idle cell's cursor — is taken
 * over in place instead: the newest answer keeps the cell's turn rather than
 * queuing behind cells that answered after the first one.
 */
export function enqueue(
  queue: readonly QueuedAnswer[],
  { sessionId, utteranceId }: QueuedAnswer,
  isOwed: (queued: QueuedAnswer) => boolean = () => true,
): readonly QueuedAnswer[] {
  // Keyed on the utterance alone: an id names one answer from one cell, and
  // seeing it twice (a re-render, a re-broadcast) is the same arrival.
  if (queue.some((queued) => queued.utteranceId === utteranceId)) return queue;
  const isSuperseded = (queued: QueuedAnswer): boolean =>
    queued.sessionId === sessionId && !isOwed(queued);
  const fresh = { sessionId, utteranceId };
  const place = queue.findIndex(isSuperseded);
  if (place < 0) return [...queue, fresh];
  // The first superseded entry's slot is the cell's turn; any later ones of
  // the same cell are just as stale and would only be dropped at their turn.
  return [
    ...queue.slice(0, place),
    fresh,
    ...queue.slice(place + 1).filter((queued) => !isSuperseded(queued)),
  ];
}

/**
 * The oldest entry that `isUnheard` still accepts, or `null` when none is
 * left, and the queue without it and without every stale entry ahead of it.
 */
export function next(
  queue: readonly QueuedAnswer[],
  isUnheard: (entry: QueuedAnswer) => boolean,
): { readonly turn: QueuedAnswer | null; readonly queue: readonly QueuedAnswer[] } {
  if (queue.length === 0) return { turn: null, queue };
  const place = queue.findIndex(isUnheard);
  return place < 0 ? { turn: null, queue: [] } : { turn: queue[place], queue: queue.slice(place + 1) };
}

/** The queue without one cell's entries — the cell has left autoplay. */
export function dropSession(
  queue: readonly QueuedAnswer[],
  sessionId: string,
): readonly QueuedAnswer[] {
  const kept = queue.filter((queued) => queued.sessionId !== sessionId);
  return kept.length === queue.length ? queue : kept;
}
