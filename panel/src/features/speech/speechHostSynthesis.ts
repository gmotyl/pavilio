/**
 * The synthesis region of the speech-host machine: the audio prepared ahead of
 * a click, and when it is called off.
 *
 * Unit 0 of every arriving answer is WARMED, whatever its cell's mode, and the
 * cell is preparing (red) until it lands: a lit control has to be ready to
 * speak. An armed cell's newest unheard answer is also PRELOADED, the rest
 * of the part chosen on Settings, on the lowest tier and invisibly, so that a
 * click on that part plays to its end.
 *
 * ## Why an utterance has two handles
 *
 * An off cell still warms unit 0, so a disarm or a failed preload must call off
 * the remainder and leave the warm running. Only an answer that is heard,
 * leaves its queue or outlives its host loses both. Handles are numbers that
 * only count up; the store holds the abort controller behind each.
 */
import type { UnitRange } from "./runPart";
import type { Facts, HostView, StepHandlers, StepResult } from "./speechHostMachine";
import { withoutUnqueuedRuns } from "./speechHostRun";
import type { SpeechMode } from "./types";

/**
 * An answer worth warming. The list order is the warm order, and it matters: a
 * cell's last warm is the one that owns its red.
 */
export interface WarmEntry {
  readonly utteranceId: string;
  readonly sessionId: string;
  /** When it arrived. */
  readonly at: number;
  readonly mode: SpeechMode;
  /** The newest answer of its cell. */
  readonly newest: boolean;
  readonly heard: boolean;
  readonly unitCount: number;
  /** The units to preload, besides unit 0, which is warmed whatever the range. */
  readonly preloadRange: UnitRange;
}

/** What a cell with work out holds now. */
export interface CellWork {
  readonly queuedIds: readonly string[];
  readonly heardIds: ReadonlySet<string>;
  readonly mode: SpeechMode;
  readonly newestIds: readonly string[];
}

/** One utterance's claim on the synthesizer; kept until it is called off, settled or not. */
interface UtteranceWork {
  readonly sessionId: string;
  readonly warm: number | null;
  readonly preload: {
    readonly handle: number;
    /**
     * The units asked for on this claim. One that landed stays in even once
     * the cache has evicted it: Play fetches it again, never a preload.
     */
    readonly requested: ReadonlySet<number>;
  } | null;
}

/** A preload unit requested and not settled yet: only these can be promoted. */
interface PendingUnit {
  readonly sessionId: string;
  readonly utteranceId: string;
  readonly unit: number;
  readonly handle: number;
  readonly promoted: boolean;
}

export interface SynthesisFacts {
  /** Utterances whose first unit was asked for, so none is warmed twice. */
  readonly warmed: ReadonlySet<string>;
  /**
   * The warm each session waits on. By handle and not by utterance: a remount
   * warms the same utterance again, and the first warm must not end its red.
   */
  readonly warming: ReadonlyMap<string, number>;
  readonly work: ReadonlyMap<string, UtteranceWork>;
  /** By utterance and unit, in request order. */
  readonly pending: ReadonlyMap<string, PendingUnit>;
  /**
   * Utterances with a failed preload since the last warming pass. A record
   * only: what stops the remaining units is the abort of their handle, and that
   * nothing but a warming pass, which clears these marks first, requests units.
   */
  readonly failed: ReadonlySet<string>;
  /** The newest handle given out. */
  readonly lastHandle: number;
}

export type SynthesisEvent =
  /**
   * An opportunity to prepare audio: an arrival, a mode change, a reconnect, the
   * tab coming back. Also the one retry of a failed preload. An utterance whose
   * language is not known yet is left out: it is marked warmed by id, so a warm
   * in the provisional voice would be the only one it ever got.
   */
  | { type: "warmingPass"; entries: readonly WarmEntry[] }
  /** A page is about to play from `unit`, the one the click waits on. */
  | {
      type: "pageWarmRequested";
      utteranceId: string;
      sessionId: string;
      unit: number;
      unitCount: number;
    }
  /** Landed, failed or aborted alike. */
  | { type: "warmSettled"; sessionId: string; handle: number }
  | {
      type: "preloadSettled";
      utteranceId: string;
      unit: number;
      handle: number;
      result: "landed" | "failed" | "aborted";
    }
  /**
   * On a change of look, and when the list of warmable answers changed. A pass
   * with the same list (a reconnect, a tab return) is not followed by a look.
   */
  | { type: "cellLookedAt"; sessionId: string | null }
  /**
   * The queues, heard sets or modes moved. A cell not listed holds nothing:
   * every cell with work out is listed, and every cell with an answer that had
   * a run (`RunFacts.ranIn`).
   */
  | { type: "workReleased"; cells: ReadonlyMap<string, CellWork> }
  /** Aborts, and forgets the warm mark: the text coming back warms afresh. */
  | { type: "utteranceForgotten"; utteranceId: string }
  | { type: "pageStopped"; sessionId: string; utteranceId: string | null }
  | { type: "unmounted" };

export type SynthesisEffect =
  | {
      type: "synthesize";
      handle: number;
      tier: "warm" | "preload";
      sessionId: string;
      utteranceId: string;
      unit: number;
    }
  /** Repeat the unit's pending request on the warm tier, which moves it ahead. */
  | { type: "promote"; utteranceId: string; unit: number }
  | { type: "abort"; handle: number };

export const initialSynthesisFacts: SynthesisFacts = {
  warmed: new Set(),
  warming: new Map(),
  work: new Map(),
  pending: new Map(),
  failed: new Set(),
  lastHandle: 0,
};

/** Nothing happened: the very facts handed in, and nothing to run. */
function same(facts: Facts): StepResult {
  return { facts, effects: [] };
}

function withSynthesis(facts: Facts, patch: Partial<SynthesisFacts>): Facts {
  return { ...facts, synthesis: { ...facts.synthesis, ...patch } };
}

/** Runs `next` on the facts so far for each item, collecting the effects in order. */
function each<T>(
  facts: Facts,
  items: Iterable<T>,
  next: (facts: Facts, item: T) => StepResult,
): StepResult {
  let result = same(facts);
  for (const item of items) {
    const { facts: after, effects } = next(result.facts, item);
    result = { facts: after, effects: [...result.effects, ...effects] };
  }
  return result;
}

function withEntry<K, V>(map: ReadonlyMap<K, V>, key: K, value: V): ReadonlyMap<K, V> {
  return new Map(map).set(key, value);
}

/** The collection without `key`; the same one when it was not in it. */
function without<K, V>(map: ReadonlyMap<K, V>, key: K): ReadonlyMap<K, V> {
  if (!map.has(key)) return map;
  const next = new Map(map);
  next.delete(key);
  return next;
}

function minus<T>(set: ReadonlySet<T>, item: T): ReadonlySet<T> {
  return set.has(item) ? new Set([...set].filter((other) => other !== item)) : set;
}

const pendingKey = (utteranceId: string, unit: number): string => `${utteranceId}#${unit}`;

function withPreparing(view: HostView, sessionId: string, preparing: boolean): HostView {
  const { preparingSessionIds: current } = view;
  if (current.has(sessionId) === preparing) return view;
  return {
    ...view,
    preparingSessionIds: preparing ? new Set([...current, sessionId]) : minus(current, sessionId),
  };
}

function endPreparing(facts: Facts, sessionId: string): Facts {
  const warming = without(facts.synthesis.warming, sessionId);
  const view = withPreparing(facts.view, sessionId, false);
  if (warming === facts.synthesis.warming && view === facts.view) return facts;
  return { ...withSynthesis(facts, { warming }), view };
}

function warm(
  facts: Facts,
  { utteranceId, sessionId, unitCount }: Pick<WarmEntry, "utteranceId" | "sessionId" | "unitCount">,
  unit: number,
): StepResult {
  const { synthesis } = facts;
  if (synthesis.warmed.has(utteranceId)) return same(facts);
  const warmed = new Set([...synthesis.warmed, utteranceId]);
  if (unit >= unitCount) return same(withSynthesis(facts, { warmed }));

  const handle = synthesis.lastHandle + 1;
  const preload = synthesis.work.get(utteranceId)?.preload ?? null;
  return {
    facts: {
      ...withSynthesis(facts, {
        warmed,
        warming: withEntry(synthesis.warming, sessionId, handle),
        work: withEntry(synthesis.work, utteranceId, { sessionId, warm: handle, preload }),
        lastHandle: handle,
      }),
      // Red from the moment it is asked for: waiting in the synthesizer's queue
      // is waiting for audio too.
      view: withPreparing(facts.view, sessionId, true),
    },
    effects: [{ type: "synthesize", handle, tier: "warm", sessionId, utteranceId, unit }],
  };
}

/** The range's units not asked for yet, unit 0 left to the warm, all on the utterance's one preload handle. */
function preload(facts: Facts, { utteranceId, sessionId, preloadRange }: WarmEntry): StepResult {
  const { synthesis } = facts;
  const work = synthesis.work.get(utteranceId);
  const requested = new Set(work?.preload?.requested);
  const units: number[] = [];
  for (let unit = Math.max(1, preloadRange.from); unit < preloadRange.to; unit += 1) {
    if (!requested.has(unit)) units.push(unit);
  }
  if (units.length === 0) return same(facts);

  const handle = work?.preload?.handle ?? synthesis.lastHandle + 1;
  const pending = new Map(synthesis.pending);
  for (const unit of units) {
    requested.add(unit);
    const key = pendingKey(utteranceId, unit);
    pending.set(key, { sessionId, utteranceId, unit, handle, promoted: false });
  }
  return {
    facts: withSynthesis(facts, {
      work: withEntry(synthesis.work, utteranceId, {
        sessionId,
        warm: work?.warm ?? null,
        preload: { handle, requested },
      }),
      pending,
      lastHandle: Math.max(synthesis.lastHandle, handle),
    }),
    effects: units.map((unit) => ({
      type: "synthesize", handle, tier: "preload", sessionId, utteranceId, unit,
    })),
  };
}

/** Calls off the preloads alone, and forgets them, so a later pass asks for them again. */
function abortPreloads(facts: Facts, utteranceId: string): StepResult {
  const { work, pending } = facts.synthesis;
  const claim = work.get(utteranceId);
  if (!claim?.preload) return same(facts);
  return {
    facts: withSynthesis(facts, {
      work:
        claim.warm === null
          ? without(work, utteranceId)
          : withEntry(work, utteranceId, { ...claim, preload: null }),
      pending: new Map([...pending].filter(([, unit]) => unit.utteranceId !== utteranceId)),
    }),
    effects: [{ type: "abort", handle: claim.preload.handle }],
  };
}

/** Calls off the preloads and the warm. The warm mark stays: it is not asked for again. */
function abortUtterance(facts: Facts, utteranceId: string): StepResult {
  const { facts: after, effects } = abortPreloads(facts, utteranceId);
  const claim = after.synthesis.work.get(utteranceId);
  if (!claim) return { facts: after, effects };
  return {
    facts: withSynthesis(after, { work: without(after.synthesis.work, utteranceId) }),
    effects: claim.warm === null ? effects : [...effects, { type: "abort", handle: claim.warm }],
  };
}

function forget(facts: Facts, utteranceId: string): StepResult {
  const { facts: after, effects } = abortUtterance(facts, utteranceId);
  const { warmed } = after.synthesis;
  if (!warmed.has(utteranceId)) return { facts: after, effects };
  return { facts: withSynthesis(after, { warmed: minus(warmed, utteranceId) }), effects };
}

export const synthesisHandlers: StepHandlers<SynthesisEvent> = {
  warmingPass(facts, { entries }) {
    const start =
      facts.synthesis.failed.size === 0 ? facts : withSynthesis(facts, { failed: new Set() });
    const warms = each(start, entries, (now, entry) => warm(now, entry, 0));
    // Only a cell's newest answer is preloaded, and never a heard one: an older
    // answer or a replay pays for itself on its click. The synthesizer serves a
    // tier in request order, so the newest arrival goes first.
    const wanted = entries
      .filter(({ mode, newest, heard }) => mode !== "off" && newest && !heard)
      .sort((a, b) => b.at - a.at);
    const preloads = each(warms.facts, wanted, preload);
    return { facts: preloads.facts, effects: [...warms.effects, ...preloads.effects] };
  },

  pageWarmRequested(facts, event) {
    return warm(facts, event, event.unit);
  },

  warmSettled(facts, { sessionId, handle }) {
    // A newer warm took the cell over: the click would play that one, and it
    // owns the cell's colour. A failed warm does end the red, and the click
    // pays for the synthesis itself.
    if (facts.synthesis.warming.get(sessionId) !== handle) return same(facts);
    return same(endPreparing(facts, sessionId));
  },

  preloadSettled(facts, { utteranceId, unit, handle, result }) {
    const key = pendingKey(utteranceId, unit);
    const settled =
      facts.synthesis.pending.get(key)?.handle === handle
        ? withSynthesis(facts, { pending: without(facts.synthesis.pending, key) })
        : facts;
    // Called off is not failed.
    if (result !== "failed") return same(settled);

    const { work, failed } = settled.synthesis;
    const marked = withSynthesis(settled, { failed: new Set([...failed, utteranceId]) });
    const claim = work.get(utteranceId);
    if (!claim?.preload) return same(marked);
    // A synthesizer that is down is not walked through the rest of the answer.
    if (claim.preload.handle === handle) return abortPreloads(marked, utteranceId);
    // A late failure of a request already called off takes the unit's mark off
    // the newer request, so the next pass asks for it twice: kept as it was, and
    // pinned by a test. Those two requests share a handle, so the first to
    // settle ends the unit's pending state; before the machine, the second did.
    const requested = minus(claim.preload.requested, unit);
    return same(
      withSynthesis(marked, {
        work: withEntry(work, utteranceId, { ...claim, preload: { ...claim.preload, requested } }),
      }),
    );
  },

  cellLookedAt(facts, { sessionId }) {
    const { pending } = facts.synthesis;
    const waiting = [...pending].filter(
      ([, unit]) => unit.sessionId === sessionId && !unit.promoted,
    );
    if (waiting.length === 0) return same(facts);
    const next = new Map(pending);
    for (const [key, unit] of waiting) next.set(key, { ...unit, promoted: true });
    return {
      facts: withSynthesis(facts, { pending: next }),
      effects: waiting.map(([, { utteranceId, unit }]) => ({ type: "promote", utteranceId, unit })),
    };
  },

  workReleased(facts, { cells }) {
    const playingId = facts.run.current?.utteranceId;
    const { facts: after, effects } = each(facts, facts.synthesis.work, (now, [id, { sessionId }]) => {
      const cell = cells.get(sessionId);
      // Heard, or out of reach: nothing of it is wanted any more.
      if (!cell?.queuedIds.includes(id) || cell.heardIds.has(id)) return abortUtterance(now, id);
      // A newer answer does not make the one being spoken less wanted: its
      // preloads are the run's lookahead. A disarm calls them off all the same.
      const superseded = !cell.newestIds.includes(id) && id !== playingId;
      return cell.mode === "off" || superseded ? abortPreloads(now, id) : same(now);
    });
    // The same news lets the run region forget the answers no cursor reaches now.
    return { facts: withoutUnqueuedRuns(after, cells), effects };
  },

  utteranceForgotten(facts, { utteranceId }) {
    return forget(facts, utteranceId);
  },

  pageStopped(facts, { sessionId, utteranceId }) {
    const { facts: after, effects } =
      utteranceId === null ? same(facts) : forget(facts, utteranceId);
    return { facts: endPreparing(after, sessionId), effects };
  },

  unmounted(facts) {
    // The warm marks go too, so a development double mount warms afresh. The
    // preparing cells stay as they are: that remount's warms own them.
    const { facts: after, effects } = each(facts, facts.synthesis.work.keys(), abortUtterance);
    return { facts: withSynthesis(after, { warmed: new Set(), warming: new Map() }), effects };
  },
};
