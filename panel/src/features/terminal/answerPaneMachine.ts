/**
 * The answer-pane machine: the pure per-session function from the answer
 * pane's facts and one event to the next facts and the effects to run.
 *
 * It is called only by the waiting store (`answerWaiting.ts`), which owns the
 * timers, the activity subscription and the listeners. Everything here is
 * data in, data out: no timers, no clock, no DOM, and only `import type`
 * imports — the drift gate holds this file to that.
 *
 * The facts fall into four independent regions — the agent spell, the send,
 * the hold and the voice — plus the last activity state seen and the boxed
 * newest-answer id. Why each rule exists is told at length in the header of
 * `answerWaiting.ts`; this file states the rules.
 */
import type { ActivityState } from "./useTerminalActivityChannel";

export interface AnswerWaitingSnapshot {
  /** The pane's body has handed over to the waiting state. */
  readonly waiting: boolean;
  /**
   * A reply to a draft this cell sent is still expected. True for as long as
   * that wait lasts — including after a transport press has taken the body back
   * to the answer, which is what keeps the mark on the play button.
   */
  readonly pending: boolean;
}

/** The shared "nothing is pending here" snapshot — one object, so a cell with no
 *  entry hands `useSyncExternalStore` the same reference every read. */
export const SETTLED: AnswerWaitingSnapshot = Object.freeze({ waiting: false, pending: false });

export const BODY_HANDED_OVER: AnswerWaitingSnapshot = Object.freeze({
  waiting: true,
  pending: true,
});

export const MARK_ONLY: AnswerWaitingSnapshot = Object.freeze({ waiting: false, pending: true });

/** The agent took the body on its own account: no draft of yours is outstanding. */
export const AGENT_HAS_THE_BODY: AnswerWaitingSnapshot = Object.freeze({
  waiting: true,
  pending: false,
});

/**
 * The agent spell region.
 *
 * - `quiet` — no window running and no claim,
 * - `debouncing` — a busy spell is weighing whether its output is work,
 * - `claimed` — the busy spell outlived the window: the agent has a claim on
 *   the body (the agent claim),
 * - `quietWindow` — still claimed, while a spell of silence is weighing
 *   whether the agent stopped.
 */
export type Spell = "quiet" | "debouncing" | "claimed" | "quietWindow";

export interface Facts {
  /** The last activity state seen. */
  readonly activity: ActivityState;
  readonly spell: Spell;
  /** An arrival ended the spell while the activity may still read busy. */
  readonly answered: boolean;
  /** A launcher press is waiting for the agent it asked for. */
  readonly starting: boolean;
  /** The claim waits for the sentence being read. */
  readonly deferred: boolean;
  readonly send:
    | { readonly kind: "none" }
    | { readonly kind: "pending" | "markOnly"; readonly sentOn: string | null };
  readonly hold: "free" | "held";
  readonly voice: "silent" | "speaking";
  /** The boxed newest-answer id: `null` = never told (the seeding rule). */
  readonly newest: { readonly id: string | null } | null;
}

export type Effect = "startDebounce" | "cancelDebounce" | "startQuiet" | "cancelQuiet";

export type Event =
  | { type: "activity"; state: ActivityState }
  | { type: "watch" }
  | { type: "beginWaiting"; sentOn: string | null }
  | { type: "agentStarting" }
  | { type: "showWave" }
  | { type: "speaking"; speaking: boolean }
  | { type: "utterance"; id: string | null }
  | { type: "transport" }
  | { type: "hold" }
  | { type: "release" }
  | { type: "newestAnswer"; id: string | null }
  | { type: "forget" }
  | { type: "debounceElapsed" }
  | { type: "quietElapsed" };

export interface StepResult {
  facts: Facts;
  effects: readonly Effect[];
  outcome?: { wasHeld: boolean };
}

/** A fresh session: nothing sent, nothing claimed, nothing held, nothing told. */
export function initialFacts(activity: ActivityState): Facts {
  return {
    activity,
    spell: "quiet",
    answered: false,
    starting: false,
    deferred: false,
    send: { kind: "none" },
    hold: "free",
    voice: "silent",
    newest: null,
  };
}

/** Whether the agent has a claim on the body — earned, never read off `activity`. */
function claimed(facts: Facts): boolean {
  return facts.spell === "claimed" || facts.spell === "quietWindow";
}

/**
 * The next facts and the effects to run for one event.
 *
 * Not implemented yet: the store still runs its own transitions, and this
 * returns the facts unchanged with no effects.
 */
export function step(facts: Facts, _event: Event): StepResult {
  return { facts, effects: [] };
}

/** What the facts add up to, as one of the four shared snapshots. */
export function derive(facts: Facts): AnswerWaitingSnapshot {
  // The hold, ahead of both triggers rather than inside either: the user asked
  // for the text, and neither the draft they sent nor the agent's own work is
  // a reason to take it away again. A send still outstanding keeps its mark on
  // the play button, exactly as a transport press leaves it.
  const sent = facts.send.kind !== "none";
  if (facts.hold === "held") return sent ? MARK_ONLY : SETTLED;
  const sendHasTheBody = facts.send.kind === "pending";
  // The claim, not `activity === "busy"`: a busy spell has a claim on the body
  // only once it has outlived the debounce window. The deferral is asked
  // SECOND, and only of a claim the window already allowed.
  const agentHasTheBody = claimed(facts) && !facts.deferred;
  if (sent) return sendHasTheBody || agentHasTheBody ? BODY_HANDED_OVER : MARK_ONLY;
  // The launcher press sits beside the agent's own claim and yields the same
  // snapshot, because it IS the same fact told one moment earlier: work is
  // coming and the body has nothing to show. It is deliberately NOT subject to
  // `deferred` — the deferral is politeness towards a sentence the agent
  // interrupted, and this trigger is the user's own press, which is never the
  // rude party.
  return facts.starting || agentHasTheBody ? AGENT_HAS_THE_BODY : SETTLED;
}
