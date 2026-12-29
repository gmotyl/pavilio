/**
 * The autoplay region of the speech-host machine, tested as the pure function
 * it is: facts and an event in, facts and effects out. No React, no channel.
 */
import { describe, expect, it } from "vitest";
import type { AutoplayCell } from "../speechHostAutoplay";
import { type Effect, type Event, type Facts, initialFacts, step, view } from "../speechHostMachine";
import type { TransportStep } from "../speechHostTypes";
import { MAX_PENDING, MAX_PREVIOUS } from "../utteranceQueue";

const NOTHING: readonly Effect[] = [];
const LIMIT = MAX_PREVIOUS + 1 + MAX_PENDING;

/** Runs the events in order; the facts at the end and every effect on the way. */
function play(from: Facts, ...events: readonly Event[]): { facts: Facts; effects: Effect[] } {
  let facts = from;
  const effects: Effect[] = [];
  for (const event of events) {
    const result = step(facts, event);
    facts = result.facts;
    effects.push(...result.effects);
  }
  return { facts, effects };
}

/**
 * An autoplay cell owed these answers, `[id, at]`, oldest first: the cursor is
 * on the first one, and nothing was heard.
 */
const cell = (
  sessionId: string,
  owed: readonly (readonly [id: string, at: number])[] = [],
  overrides: Partial<AutoplayCell> = {},
): AutoplayCell => ({
  sessionId,
  owed: owed.map(([id, at]) => ({ id, at })),
  underId: owed[0]?.[0] ?? null,
  heardIds: new Set(),
  ...overrides,
});
const entered = (...cells: readonly AutoplayCell[]): Event => ({
  type: "autoplayCellsChanged",
  cells,
});
const turn = (...cells: readonly AutoplayCell[]): Event => ({
  type: "autoplayTurn",
  cells,
  unlocked: true,
  part: "whole",
});
const lockedTurn = (...cells: readonly AutoplayCell[]): Event => ({
  type: "autoplayTurn",
  cells,
  unlocked: false,
  part: "whole",
});
const recorded = (sessionId: string, utteranceId: string): Event => ({
  type: "autoplayRecorded",
  sessionId,
  utteranceId,
});
const pressOf =
  (type: "steppedBack" | "steppedForward") =>
  (sessionId: string, outcome: TransportStep, targetId: string | null): Event => ({
    type,
    sessionId,
    step: outcome,
    targetId,
  });
const back = pressOf("steppedBack");
const forward = pressOf("steppedForward");
const speak = (sessionId: string, utteranceId: string): Effect => ({
  type: "speak",
  sessionId,
  utteranceId,
  part: "whole",
});
const typesOf = (effects: readonly Effect[]): string[] => effects.map(({ type }) => type);

const queued = (facts: Facts): string[] =>
  facts.autoplay.queue.map(({ utteranceId }) => utteranceId);
const recordOf = (facts: Facts, sessionId: string): string[] | null => {
  const record = facts.autoplay.records.get(sessionId);
  return record ? [...record] : null;
};

/** These cells in autoplay, holding nothing. */
const listening = (...sessionIds: readonly string[]): Facts =>
  step(initialFacts, entered(...sessionIds.map((id) => cell(id)))).facts;

/** The same facts with a run in `cell-z`, which is not in autoplay. */
const withRun = (facts: Facts): Facts =>
  step(facts, {
    type: "playRequested",
    sessionId: "cell-z",
    utteranceId: "z-1",
    part: "whole",
    range: { from: 0, to: 3 },
    fromUnit: 0,
  }).facts;
const settle = (facts: Facts): Facts => {
  const { current } = facts.run;
  if (!current) throw new Error("no run is current");
  return step(facts, { type: "runSettled", runId: current.runId }).facts;
};

const A1 = cell("cell-a", [["a-1", 1]]);
const B1 = cell("cell-b", [["b-1", 2]]);

/** A run in `cell-z`, and `a-1`, then `b-1`, waiting for it to end. */
const waiting = (): Facts => step(withRun(listening("cell-a", "cell-b")), turn(A1, B1)).facts;

describe("event: autoplayCellsChanged", () => {
  it("records what an entering cell already holds, and never speaks it", () => {
    const holding = cell("cell-a", [["a-1", 1], ["a-2", 2]]);
    const { facts, effects } = play(initialFacts, entered(holding), turn(holding));
    expect(recordOf(facts, "cell-a")).toEqual(["a-1", "a-2"]);
    expect(queued(facts)).toEqual([]);
    expect(effects).toEqual(NOTHING);
  });

  it("keeps the record of a cell that stays: an answer landing with the change is an arrival", () => {
    const { facts, effects } = play(listening("cell-a"), entered(A1, B1), turn(A1, B1));
    expect(effects).toEqual([speak("cell-a", "a-1")]);
    expect(queued(facts)).toEqual([]);
    expect(recordOf(facts, "cell-b")).toEqual(["b-1"]);
  });

  it("drops the turns and the record of a cell that leaves, and only its", () => {
    const { facts, effects } = step(waiting(), entered(B1));
    expect(queued(facts)).toEqual(["b-1"]);
    expect(recordOf(facts, "cell-a")).toBeNull();
    expect(recordOf(facts, "cell-b")).toEqual(["b-1"]);
    expect(effects).toEqual(NOTHING);
  });

  it("a cell that left and came back speaks only what arrives after", () => {
    const { facts, effects } = play(
      settle(waiting()),
      entered(),
      turn(),
      entered(A1),
      turn(A1),
    );
    expect(effects).toEqual(NOTHING);
    expect(step(facts, turn(cell("cell-a", [["a-2", 3]]))).effects).toEqual([
      speak("cell-a", "a-2"),
    ]);
  });

  it("the same cells again change nothing", () => {
    const before = waiting();
    expect(step(before, entered(cell("cell-b"), cell("cell-a"))).facts).toBe(before);
  });
});

describe("event: autoplayTurn", () => {
  it("speaks an arrival once: seen again, it is no arrival", () => {
    const { facts, effects } = step(listening("cell-a"), turn(A1));
    expect(effects).toEqual([speak("cell-a", "a-1")]);
    expect(queued(facts)).toEqual([]);
    const again = step(facts, turn(A1));
    expect(again.effects).toEqual(NOTHING);
    expect(again.facts).toBe(facts);
  });

  it("queues the arrivals of one render by arrival time, not by cell order", () => {
    const { facts, effects } = step(
      listening("cell-a", "cell-b", "cell-c"),
      turn(cell("cell-a", [["a-1", 3]]), cell("cell-b", [["b-1", 1]]), cell("cell-c", [["c-1", 2]])),
    );
    expect(effects).toEqual([speak("cell-b", "b-1")]);
    expect(queued(facts)).toEqual(["c-1", "a-1"]);
  });

  it("keeps the order found for answers sharing a stamp", () => {
    const { facts } = step(
      withRun(listening("cell-a", "cell-b")),
      turn(cell("cell-b", [["b-1", 1]]), cell("cell-a", [["a-1", 1]])),
    );
    expect(queued(facts)).toEqual(["b-1", "a-1"]);
  });

  it("queues behind what already waits, however old the arrival's stamp", () => {
    const late = cell("cell-a", [["a-1", 5]]);
    const { facts } = play(withRun(listening("cell-a", "cell-b")), turn(late), turn(late, B1));
    expect(queued(facts)).toEqual(["a-1", "b-1"]);
  });

  it("a cell's newer answer takes over the place of one no longer owed", () => {
    const { facts } = step(waiting(), turn(cell("cell-a", [["a-2", 3]]), B1));
    expect(queued(facts)).toEqual(["a-2", "b-1"]);
  });

  it("a cell's newer answer queues last while the older one is still owed", () => {
    const { facts } = step(waiting(), turn(cell("cell-a", [["a-1", 1], ["a-2", 3]]), B1));
    expect(queued(facts)).toEqual(["a-1", "b-1", "a-2"]);
  });

  it("one newer answer replaces every turn its cell no longer owes", () => {
    const { facts } = play(
      waiting(),
      turn(cell("cell-a", [["a-1", 1], ["a-2", 3]]), B1),
      turn(cell("cell-a", [["a-3", 4]]), B1),
    );
    expect(queued(facts)).toEqual(["a-3", "b-1"]);
  });

  it("records arrivals while locked, and unlocking later does not speak them", () => {
    const { facts, effects } = play(listening("cell-a"), lockedTurn(A1), turn(A1));
    expect(recordOf(facts, "cell-a")).toEqual(["a-1"]);
    expect(effects).toEqual(NOTHING);
    expect(step(facts, turn(cell("cell-a", [["a-2", 2]]))).effects).toEqual([
      speak("cell-a", "a-2"),
    ]);
  });

  it("empties the queue while locked", () => {
    const { facts, effects } = play(settle(waiting()), lockedTurn(A1, B1), turn(A1, B1));
    expect(queued(facts)).toEqual([]);
    expect(effects).toEqual(NOTHING);
  });

  it("locked during a run, records the arrival and leaves the queue to the run's end", () => {
    const { facts } = step(waiting(), lockedTurn(cell("cell-a", [["a-1", 1], ["a-2", 3]]), B1));
    expect(queued(facts)).toEqual(["a-1", "b-1"]);
    expect(recordOf(facts, "cell-a")).toEqual(["a-1", "a-2"]);
  });

  it.each<[string, readonly Event[]]>([
    ["speaking", []],
    ["paused", [{ type: "pausedChanged", pausedSessionId: "cell-z" }]],
    ["stopped, not settled yet", [{ type: "stopRequested", sessionId: "cell-z", onlyOwnRun: false }]],
  ])("gives no turn while a run is %s, and gives it once that settled", (_label, events) => {
    const before = play(waiting(), ...events).facts;
    const during = step(before, turn(A1, B1));
    expect(during.effects).toEqual(NOTHING);
    expect(during.facts).toBe(before);

    const after = step(settle(during.facts), turn(A1, B1));
    expect(after.effects).toEqual([speak("cell-a", "a-1")]);
    expect(queued(after.facts)).toEqual(["b-1"]);
  });

  it.each<[string, readonly AutoplayCell[]]>([
    ["was heard meanwhile", [{ ...A1, heardIds: new Set(["a-1"]) }]],
    ["is no longer under the cursor", [{ ...A1, underId: "a-0" }]],
    ["is in a cell out of autoplay", []],
  ])("drops a head that %s, and tries the next one", (_label, cells) => {
    const { facts, effects } = step(settle(waiting()), turn(...cells, B1));
    expect(effects).toEqual([speak("cell-b", "b-1")]);
    expect(queued(facts)).toEqual([]);
  });

  it("with only stale heads, speaks nothing and leaves the queue empty", () => {
    const { facts, effects } = step(settle(waiting()), turn());
    expect(effects).toEqual(NOTHING);
    expect(queued(facts)).toEqual([]);
  });

  it("passes over a cell that never entered", () => {
    const before = listening("cell-a");
    const { facts, effects } = step(before, turn(B1));
    expect(effects).toEqual(NOTHING);
    expect(facts).toBe(before);
  });

  it("drops the oldest id of a record past what a queue can hold", () => {
    let facts = listening("cell-a");
    for (let at = 0; at <= LIMIT; at += 1) {
      facts = step(facts, lockedTurn(cell("cell-a", [[`a-${at}`, at]]))).facts;
    }
    expect(recordOf(facts, "cell-a")).toEqual(
      Array.from({ length: LIMIT }, (_, index) => `a-${index + 1}`),
    );
  });
});

describe("a run cut by another cell's", () => {
  const A2 = cell("cell-a", [["a-1", 1], ["a-2", 2]]);
  const step2: Effect = { type: "moveQueue", sessionId: "cell-a", command: "next", from: "a-1" };
  const playIn = (sessionId: string, utteranceId: string): Event => ({
    type: "playRequested",
    sessionId,
    utteranceId,
    part: "whole",
    range: { from: 0, to: 1 },
    fromUnit: 0,
  });
  /** `a-1` runs, with `a-2` queued behind it. */
  const speaking = (): Facts =>
    play(listening("cell-a", "cell-b"), turn(A1), playIn("cell-a", "a-1"), turn(A2)).facts;
  const cut = (): Facts => step(speaking(), playIn("cell-z", "z-1")).facts;
  const effectsAfter = (facts: Facts, ...cells: readonly AutoplayCell[]): Effect[] => [
    ...step(settle(facts), turn(...cells)).effects,
  ];

  it("steps its cell onto the answer behind it, then speaks that one", () => {
    const stepped = step(settle(cut()), turn(A2));
    expect(stepped.effects).toEqual([step2]);
    // The voice has not fallen silent while the turn waits for the step.
    expect(step(stepped.facts, { type: "silenceChecked" }).effects).toEqual(NOTHING);

    const given = step(stepped.facts, turn(cell("cell-a", [["a-2", 2]])));
    expect(given.effects).toEqual([speak("cell-a", "a-2")]);
    expect(queued(given.facts)).toEqual([]);
  });

  it("an arrival that took the cursor meanwhile has the turn instead, and the end is reported without one", () => {
    const { facts } = step(settle(cut()), turn(A2));
    const over = (id: string) => cell("cell-a", [[id, 3], ["a-2", 2]]);
    expect(step(facts, turn(over("a-3"))).effects).toEqual([speak("cell-a", "a-3")]);

    const recovered = play(facts, recorded("cell-a", "a-r"), turn(over("a-r")), {
      type: "silenceChecked",
    });
    expect(recovered.effects).toEqual([{ type: "notifyRun", event: { type: "end" } }]);
  });

  it("leaves the answer behind it when the cut one has a turn of its own", () => {
    // `a-2` landed over the waiting `a-1` and was played by hand, ahead of both turns.
    const over = cell("cell-a", [["a-2", 2], ["a-1", 1]]);
    const { facts } = play(waiting(), turn(over), playIn("cell-a", "a-2"), playIn("cell-z", "z-1"));
    expect(queued(facts)).toEqual(["a-1", "b-1", "a-2"]);

    const after = step(settle(facts), turn(over));
    expect(after.effects).toEqual([speak("cell-a", "a-2")]);
  });

  it("only the answer directly behind it is stepped onto", () => {
    const between = cell("cell-a", [["a-1", 1], ["a-r", 2], ["a-2", 3]]);
    const { facts } = step(cut(), recorded("cell-a", "a-r"));
    expect(effectsAfter(facts, between)).toEqual(NOTHING);
  });

  it.each<[string, () => Facts]>([
    ["a press back", () => step(cut(), back("cell-a", "none", null)).facts],
    ["a press forward", () => step(cut(), forward("cell-a", "ontoWave", null)).facts],
    ["a stop of the cell", () =>
      step(cut(), { type: "stopRequested", sessionId: "cell-a", onlyOwnRun: true }).facts],
    ["another answer under the cursor in between", () =>
      step(cut(), turn(cell("cell-a", [["a-r", 3], ["a-2", 2]]))).facts],
    ["a new run of it", () => play(cut(), playIn("cell-a", "a-1")).facts],
    ["leaving autoplay and coming back", () => play(cut(), entered(), entered(A1)).facts],
  ])("ends with %s", (_label, facts) => {
    expect(effectsAfter(facts(), A2)).toEqual(NOTHING);
  });

  it.each<[string, readonly Event[]]>([
    ["plays out", []],
    ["was stopped", [{ type: "stopRequested", sessionId: "cell-a", onlyOwnRun: false }, playIn("cell-z", "z-1")]],
    ["failed", [{ type: "playbackFailed", sessionId: "cell-a", kind: "synthesis" }, playIn("cell-z", "z-1")]],
    ["was refused", [{ type: "playbackFailed", sessionId: "cell-a", kind: "refused" }, playIn("cell-z", "z-1")]],
    ["was replayed in its own cell, and that run failed", [
      playIn("cell-a", "a-1"),
      { type: "playbackFailed", sessionId: "cell-a", kind: "synthesis" },
    ]],
    ["was held", [{ type: "pausedChanged", pausedSessionId: "cell-a" }, playIn("cell-z", "z-1")]],
  ])("never starts for a run that %s", (_label, events) => {
    expect(effectsAfter(play(speaking(), ...events).facts, A2)).toEqual(NOTHING);
  });
});

describe("event: autoplayRecorded", () => {
  it("keeps the view's reference, and the answer is never spoken", () => {
    const before = listening("cell-a");
    const { facts, effects } = step(before, recorded("cell-a", "a-1"));
    expect(view(facts)).toBe(view(before));
    expect(effects).toEqual(NOTHING);
    expect(step(facts, turn(A1)).effects).toEqual(NOTHING);
  });

  it("leaves a turn already queued alone", () => {
    expect(queued(step(waiting(), recorded("cell-a", "a-1")).facts)).toEqual(["a-1", "b-1"]);
  });

  it("changes nothing for a cell out of autoplay", () => {
    const before = listening("cell-a");
    expect(step(before, recorded("cell-b", "b-1")).facts).toBe(before);
  });

  it("one recorded again is the newest, so the oldest dropped past the bound is another", () => {
    const again = play(
      listening("cell-a"),
      recorded("cell-a", "a-1"),
      recorded("cell-a", "a-2"),
      recorded("cell-a", "a-1"),
    ).facts;
    expect(recordOf(again, "cell-a")).toEqual(["a-2", "a-1"]);

    const more = Array.from({ length: LIMIT - 1 }, (_, index) => `a-${index + 3}`);
    const { facts } = play(again, ...more.map((id) => recorded("cell-a", id)));
    expect(recordOf(facts, "cell-a")).toEqual(["a-1", ...more]);
  });
});

/** What both directions share; `wave` is the step that crosses the wave that way. */
function stepRules(
  press: typeof back,
  command: "previous" | "next",
  wave: "offWave" | "ontoWave",
): void {
  it("moves the cursor: unlock, then the queue, and the target is recorded and silent", () => {
    const { facts, effects } = step(listening("cell-a"), press("cell-a", "moved", "a-1"));
    expect(effects).toEqual([
      { type: "unlock" },
      { type: "moveQueue", sessionId: "cell-a", command },
    ]);
    expect(recordOf(facts, "cell-a")).toEqual(["a-1"]);
    // The cursor lands there, which looks exactly like an arrival.
    expect(step(facts, turn(A1)).effects).toEqual(NOTHING);
  });

  it("moves the cursor of a cell out of autoplay, with nothing to record", () => {
    const { facts, effects } = step(initialFacts, press("cell-a", "moved", "a-1"));
    expect(typesOf(effects)).toEqual(["unlock", "moveQueue"]);
    expect(facts.autoplay).toBe(initialFacts.autoplay);
  });

  it.each(["a-1", null])("across the wave only unlocks, and records nothing (target %s)", (id) => {
    const before = listening("cell-a");
    const { facts, effects } = step(before, press("cell-a", wave, id));
    expect(effects).toEqual([{ type: "unlock" }]);
    expect(facts.autoplay).toBe(before.autoplay);
  });

  it.each(["moved", "none"] as const)("with no target has no effects (%s)", (outcome) => {
    const before = listening("cell-a");
    const { facts, effects } = step(before, press("cell-a", outcome, null));
    expect(effects).toEqual(NOTHING);
    expect(facts.autoplay).toBe(before.autoplay);
  });

  it.each([
    ["a move", "moved", "a-1"],
    ["a wave step", wave, "a-1"],
    ["a press with nowhere to go", "none", null],
  ] as const)("%s makes the cell the stepped one, until the next run", (_label, outcome, id) => {
    const before = withRun(listening("cell-a"));
    const { facts } = step(before, press("cell-a", outcome, id));
    expect(view(facts)).toEqual({ ...view(before), steppedSessionId: "cell-a" });
    expect(facts.run).toBe(before.run);
    expect(view(withRun(facts)).steppedSessionId).toBeNull();
  });

  it("stepping the same cell again keeps the view's reference", () => {
    const before = step(listening("cell-a"), press("cell-a", "moved", "a-1")).facts;
    expect(view(step(before, press("cell-a", "moved", "a-2")).facts)).toBe(view(before));
  });

  it("leaves the turns alone: the one the cursor left is dropped when it comes up", () => {
    const { facts } = step(waiting(), press("cell-a", "moved", "a-0"));
    expect(queued(facts)).toEqual(["a-1", "b-1"]);
    const { effects } = step(settle(facts), turn(cell("cell-a", [["a-0", 0]]), B1));
    expect(effects).toEqual([speak("cell-b", "b-1")]);
  });
}

// The port's type lets it answer either press with any step. The last rows of
// each block are answers it never gives, read the way the host always read them.
describe("event: steppedBack", () => {
  stepRules(back, "previous", "offWave");

  it.each([
    ["none", []],
    ["ontoWave", ["unlock", "moveQueue"]],
  ] as const)("answered %s with a target", (outcome, expected) => {
    const { effects } = step(listening("cell-a"), back("cell-a", outcome, "a-1"));
    expect(typesOf(effects)).toEqual(expected);
  });
});

describe("event: steppedForward", () => {
  stepRules(forward, "next", "ontoWave");

  it.each([
    ["none", ["unlock", "moveQueue"]],
    ["offWave", ["unlock", "moveQueue"]],
  ] as const)("answered %s with a target", (outcome, expected) => {
    const { effects } = step(listening("cell-a"), forward("cell-a", outcome, "a-1"));
    expect(typesOf(effects)).toEqual(expected);
  });
});
