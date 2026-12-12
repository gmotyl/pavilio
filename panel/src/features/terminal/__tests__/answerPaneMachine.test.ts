/**
 * The answer-pane machine, tested as the pure function it is: facts in,
 * snapshot out. No store, no timers, no activity channel.
 */
import { describe, expect, it } from "vitest";
import {
  AGENT_HAS_THE_BODY,
  type AnswerWaitingSnapshot,
  BODY_HANDED_OVER,
  derive,
  type Facts,
  initialFacts,
  MARK_ONLY,
  SETTLED,
  type Spell,
} from "../answerPaneMachine";
import type { ActivityState } from "../useTerminalActivityChannel";

type SendKind = "none" | "pending" | "markOnly";

const facts = (
  hold: Facts["hold"],
  send: SendKind,
  spell: Spell,
  deferred: boolean,
  starting: boolean,
): Facts => ({
  ...initialFacts("busy"),
  hold,
  send: send === "none" ? { kind: "none" } : { kind: send, sentOn: "u-1" },
  spell,
  deferred,
  starting,
});

describe("derive", () => {
  // Every branch of the store's `derive(entry)` before the move. `claimed` and
  // `quietWindow` both carry the agent's claim (a quiet window only ever runs
  // on a claimed spell); `quiet` and `debouncing` carry none.
  const rows: ReadonlyArray<
    [string, Facts["hold"], SendKind, Spell, boolean, boolean, AnswerWaitingSnapshot]
  > = [
    // The hold outranks every trigger.
    ["held, no send, claimed, starting", "held", "none", "claimed", false, true, SETTLED],
    ["held, pending send, claimed", "held", "pending", "claimed", false, false, MARK_ONLY],
    ["held, mark-only send", "held", "markOnly", "quiet", false, false, MARK_ONLY],
    // A send.
    ["pending send, no claim", "free", "pending", "quiet", false, false, BODY_HANDED_OVER],
    ["pending send, debouncing", "free", "pending", "debouncing", false, false, BODY_HANDED_OVER],
    ["pending send, deferred claim", "free", "pending", "claimed", true, false, BODY_HANDED_OVER],
    ["mark-only send, no claim", "free", "markOnly", "quiet", false, false, MARK_ONLY],
    ["mark-only send, debouncing", "free", "markOnly", "debouncing", false, false, MARK_ONLY],
    ["mark-only send, claimed", "free", "markOnly", "claimed", false, false, BODY_HANDED_OVER],
    [
      "mark-only send, claim in quiet window",
      "free",
      "markOnly",
      "quietWindow",
      false,
      false,
      BODY_HANDED_OVER,
    ],
    ["mark-only send, deferred claim", "free", "markOnly", "claimed", true, false, MARK_ONLY],
    ["mark-only send, starting", "free", "markOnly", "quiet", false, true, MARK_ONLY],
    // No send: the agent's claim and the launcher press.
    ["nothing at all", "free", "none", "quiet", false, false, SETTLED],
    ["debouncing only", "free", "none", "debouncing", false, false, SETTLED],
    ["claimed", "free", "none", "claimed", false, false, AGENT_HAS_THE_BODY],
    ["claim in quiet window", "free", "none", "quietWindow", false, false, AGENT_HAS_THE_BODY],
    ["deferred claim", "free", "none", "claimed", true, false, SETTLED],
    ["deferred claim in quiet window", "free", "none", "quietWindow", true, false, SETTLED],
    ["starting", "free", "none", "quiet", false, true, AGENT_HAS_THE_BODY],
    ["starting is never deferred", "free", "none", "claimed", true, true, AGENT_HAS_THE_BODY],
  ];

  it.each(rows)(
    "derive: table of hold × send × claim × deferred × starting → snapshot (%s)",
    (_label, hold, send, spell, deferred, starting, expected) => {
      expect(derive(facts(hold, send, spell, deferred, starting))).toBe(expected);
    },
  );
});

describe("initialFacts", () => {
  it.each<ActivityState>(["idle", "busy", "attention"])(
    "initialFacts derives SETTLED for every activity (%s)",
    (activity) => {
      const initial = initialFacts(activity);
      expect(initial.activity).toBe(activity);
      expect(derive(initial)).toBe(SETTLED);
    },
  );
});
