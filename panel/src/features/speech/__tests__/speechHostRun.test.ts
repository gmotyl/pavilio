/**
 * The run region of the speech-host machine, tested as the pure function it
 * is: facts and an event in, facts and effects out. No React, no player.
 */
import { describe, expect, it } from "vitest";
import {
  type Effect,
  type Event,
  type Facts,
  initialFacts,
  step,
  view,
} from "../speechHostMachine";
import type { RunEvent, RunOutcome } from "../speechHostRun";

const NOTHING: readonly Effect[] = [];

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

const playRequested = (
  sessionId: string,
  utteranceId: string,
  overrides: Partial<Extract<RunEvent, { type: "playRequested" }>> = {},
): RunEvent => ({
  type: "playRequested",
  sessionId,
  utteranceId,
  unitCount: 3,
  fromUnit: 0,
  ...overrides,
});
const paused = (pausedSessionId: string | null): RunEvent => ({
  type: "pausedChanged",
  pausedSessionId,
});
const stop = (sessionId: string, onlyOwnRun = false): RunEvent => ({
  type: "stopRequested",
  sessionId,
  onlyOwnRun,
});
const held = (
  overrides: Partial<Extract<RunEvent, { type: "heldRunChecked" }>> = {},
): RunEvent => ({
  type: "heldRunChecked",
  pausedSessionId: "cell-a",
  underId: "a-1",
  cursor: 0,
  pendingCount: 0,
  ...overrides,
});
const silence: RunEvent = { type: "silenceChecked" };

/** Cell A speaking `a-1`. */
const speaking = (): Facts => play(initialFacts, playRequested("cell-a", "a-1")).facts;

/** The id of the current run; a test that asks for one expects it to be there. */
function runIdOf(facts: Facts): number {
  const { current } = facts.run;
  if (!current) throw new Error("no run is current");
  return current.runId;
}
const settle = (facts: Facts): RunEvent => ({ type: "runSettled", runId: runIdOf(facts) });

/** Cell A speaking `a-1`, its run already stamped with `outcome`. */
function stamped(outcome: RunOutcome): Facts {
  const facts = speaking();
  const { current } = facts.run;
  if (!current) throw new Error("no run is current");
  return { ...facts, run: { ...facts.run, current: { ...current, outcome } } };
}

const stepped = (facts: Facts, sessionId: string): Facts => ({
  ...facts,
  view: { ...facts.view, steppedSessionId: sessionId },
});

const OUTCOMES: readonly RunOutcome[] = ["pending", "superseded", "stopped", "refused", "failed"];

describe("event: playRequested", () => {
  it("reports the start, then starts playback, on a new current run", () => {
    const { facts, effects } = step(initialFacts, playRequested("cell-a", "a-1"));
    const runId = runIdOf(facts);
    expect(facts.run.current).toEqual({
      runId,
      sessionId: "cell-a",
      utteranceId: "a-1",
      outcome: "pending",
    });
    expect(effects).toEqual([
      { type: "notifyRun", event: { type: "start", sessionId: "cell-a" } },
      { type: "startPlayback", runId, sessionId: "cell-a", utteranceId: "a-1", fromUnit: 0 },
    ]);
    expect(view(facts).lastSpokenSessionId).toBe("cell-a");
  });

  it("supersedes the old run: it settles later without counting as heard", () => {
    const before = speaking();
    const after = step(before, playRequested("cell-b", "b-1")).facts;
    expect(runIdOf(after)).not.toBe(runIdOf(before));
    expect(after.run.current?.sessionId).toBe("cell-b");

    const settled = step(after, settle(before));
    expect(settled.effects).toEqual(NOTHING);
    expect(settled.facts.run).toEqual(after.run);
  });

  it.each(OUTCOMES)("starts pending over a run already stamped %s", (outcome) => {
    const { facts } = step(stamped(outcome), playRequested("cell-a", "a-2"));
    expect(facts.run.current).toMatchObject({ utteranceId: "a-2", outcome: "pending" });
  });

  it("clears the stepped cell", () => {
    const before = stepped(speaking(), "cell-b");
    expect(view(step(before, playRequested("cell-a", "a-1")).facts).steppedSessionId).toBeNull();
  });

  it("an end not reported yet is dropped: the voice goes on", () => {
    const ended = play(speaking(), settle(speaking())).facts;
    const { effects } = play(ended, playRequested("cell-b", "b-1"), silence);
    expect(effects.map((effect) => effect.type)).toEqual(["notifyRun", "startPlayback"]);
  });

  it.each([
    ["below the first unit", -2, 0],
    ["inside", 1, 1],
    ["past the last unit", 9, 2],
  ])("clamps fromUnit into the units (%s)", (_label, fromUnit, expected) => {
    const { effects } = step(initialFacts, playRequested("cell-a", "a-1", { fromUnit }));
    expect(effects[1]).toMatchObject({ type: "startPlayback", fromUnit: expected });
  });

  it("with no units, marks the cell heard, counts an ended run and leaves the current run", () => {
    const before = speaking();
    const { facts, effects } = step(before, playRequested("cell-b", "b-1", { unitCount: 0 }));
    expect(effects).toEqual([{ type: "markHeard", sessionId: "cell-b" }]);
    expect(view(facts).runEnds).toBe(view(before).runEnds + 1);
    expect(facts.run).toEqual(before.run);
  });

  it("with no units, leaves the stepped cell, the last-spoken cell and a pending end untouched", () => {
    const before = stepped(play(speaking(), settle(speaking())).facts, "cell-b");
    const { facts } = step(before, playRequested("cell-b", "b-1", { unitCount: 0 }));
    expect(view(facts)).toEqual({ ...view(before), runEnds: view(before).runEnds + 1 });
    expect(step(facts, silence).effects).toEqual([{ type: "notifyRun", event: { type: "end" } }]);
  });

  it("replaying in the same cell keeps the view's reference", () => {
    const before = speaking();
    expect(view(step(before, playRequested("cell-a", "a-2")).facts)).toBe(view(before));
  });
});

describe("event: runSettled", () => {
  it.each(OUTCOMES)("the current run settles as %s", (outcome) => {
    const before = stamped(outcome);
    const { facts, effects } = step(before, settle(before));
    expect(effects).toEqual(
      outcome === "pending" ? [{ type: "finishUtterance", sessionId: "cell-a" }] : NOTHING,
    );
    expect(facts.run.current).toBeNull();
    expect(view(facts).runEnds).toBe(view(before).runEnds + 1);
    // However it ended, the voice did.
    expect(step(facts, silence).effects).toEqual([{ type: "notifyRun", event: { type: "end" } }]);
  });

  it("an older run counts as ended, and changes nothing else", () => {
    const first = speaking();
    const before = step(first, playRequested("cell-a", "a-1")).facts;
    const { facts, effects } = step(before, settle(first));
    expect(effects).toEqual(NOTHING);
    expect(facts.run).toEqual(before.run);
    expect(view(facts).runEnds).toBe(view(before).runEnds + 1);
  });
});

describe("event: playbackFailed", () => {
  const failed = (
    sessionId: string,
    kind: Extract<RunEvent, { type: "playbackFailed" }>["kind"],
  ): RunEvent => ({ type: "playbackFailed", sessionId, kind });

  it.each([
    ["refused", "refused"],
    ["synthesis", "failed"],
  ] as const)("%s stamps the run %s, and the run stays until it settles", (kind, outcome) => {
    const before = speaking();
    const { facts, effects } = step(before, failed("cell-a", kind));
    expect(effects).toEqual(NOTHING);
    expect(facts.run.current).toEqual({ ...before.run.current, outcome });
    expect(step(facts, settle(facts)).effects).toEqual(NOTHING);
  });

  it.each(OUTCOMES)("overwrites an outcome already stamped (%s)", (outcome) => {
    const before = stamped(outcome);
    expect(step(before, failed("cell-a", "refused")).facts.run.current?.outcome).toBe("refused");
    expect(step(before, failed("cell-a", "synthesis")).facts.run.current?.outcome).toBe("failed");
  });

  it("another cell's failure, or one with no run, changes nothing", () => {
    const before = speaking();
    expect(step(before, failed("cell-b", "synthesis")).facts).toBe(before);
    expect(step(initialFacts, failed("cell-a", "synthesis")).facts).toBe(initialFacts);
  });
});

describe("event: stopRequested", () => {
  it.each([false, true])("stops the cell's own run (onlyOwnRun: %s)", (onlyOwnRun) => {
    const { facts, effects } = step(speaking(), stop("cell-a", onlyOwnRun));
    expect(effects).toEqual([{ type: "stopPlayback" }]);
    expect(facts.run.current?.outcome).toBe("stopped");
  });

  it.each(OUTCOMES)("overwrites an outcome already stamped (%s)", (outcome) => {
    expect(step(stamped(outcome), stop("cell-a")).facts.run.current?.outcome).toBe("stopped");
  });

  it.each([
    ["another cell's run", speaking()],
    ["no run", initialFacts],
  ])("with %s, still stops playback unless onlyOwnRun", (_label, before) => {
    const any = step(before, stop("cell-b"));
    expect(any.effects).toEqual([{ type: "stopPlayback" }]);
    expect(any.facts).toBe(before);

    const own = step(before, stop("cell-b", true));
    expect(own.effects).toEqual(NOTHING);
    expect(own.facts).toBe(before);
  });
});

describe("event: heldRunChecked", () => {
  it("releases one waiting answer, then supersedes the run the cursor has left", () => {
    const before = speaking();
    const released = step(before, held({ pendingCount: 3 }));
    expect(released.effects).toEqual([
      { type: "moveQueue", sessionId: "cell-a", command: "next" },
    ]);
    expect(released.facts).toBe(before);

    const { facts, effects } = step(released.facts, held({ underId: "a-2", pendingCount: 2 }));
    expect(effects).toEqual([{ type: "stopPlayback" }]);
    expect(facts.run.current?.outcome).toBe("superseded");
    expect(step(facts, settle(facts)).effects).toEqual(NOTHING);
  });

  it("releases the only answer waiting", () => {
    expect(step(speaking(), held({ pendingCount: 1 })).effects).toEqual([
      { type: "moveQueue", sessionId: "cell-a", command: "next" },
    ]);
  });

  it("supersedes a held run the listener stepped back from", () => {
    const { facts, effects } = step(speaking(), held({ underId: "a-0", cursor: 1 }));
    expect(effects).toEqual([{ type: "stopPlayback" }]);
    expect(facts.run.current?.outcome).toBe("superseded");
  });

  it.each([
    ["the ordinary pause, nothing waiting", {}],
    ["nothing under the cursor", { underId: null, pendingCount: 2 }],
    ["no cell paused", { pausedSessionId: null, underId: "a-2" }],
    ["the paused cell is not the run's", { pausedSessionId: "cell-b", underId: "b-1" }],
  ])("no effects: %s", (_label, overrides) => {
    const before = speaking();
    const { facts, effects } = step(before, held(overrides));
    expect(effects).toEqual(NOTHING);
    expect(facts).toBe(before);
  });

  it("no effects without a run", () => {
    expect(step(initialFacts, held({ underId: "a-2" })).effects).toEqual(NOTHING);
  });

  it("[PINNED] pausing a history replay releases no waiting answer", () => {
    const before = speaking();
    const { facts, effects } = step(before, held({ cursor: 1, pendingCount: 2 }));
    expect(effects).toEqual(NOTHING);
    expect(facts).toBe(before);
  });
});

describe("event: silenceChecked", () => {
  it("reports an unreported end once", () => {
    const ended = play(speaking(), settle(speaking())).facts;
    const { facts, effects } = play(ended, silence, silence);
    expect(effects).toEqual([{ type: "notifyRun", event: { type: "end" } }]);
    expect(view(facts)).toBe(view(ended));
  });

  it.each([
    ["nothing has ended", initialFacts],
    ["a run is current", speaking()],
  ])("reports nothing while %s", (_label, before) => {
    const { facts, effects } = step(before, silence);
    expect(effects).toEqual(NOTHING);
    expect(facts).toBe(before);
  });
});

describe("event: pausedChanged", () => {
  const PAUSE: Effect = { type: "notifyRun", event: { type: "pause" } };
  const RESUME: Effect = { type: "notifyRun", event: { type: "resume" } };

  it("reports a pause once, and the resume of the run that was held", () => {
    const { effects } = play(speaking(), paused("cell-a"), paused("cell-a"), paused(null));
    expect(effects).toEqual([PAUSE, RESUME]);
  });

  it("reports nothing when nothing was held", () => {
    expect(step(speaking(), paused(null)).effects).toEqual(NOTHING);
  });

  it("a held run that is stopped reports no resume, settled or not", () => {
    const stopped = play(speaking(), paused("cell-a"), stop("cell-a")).facts;
    expect(step(stopped, paused(null)).effects).toEqual(NOTHING);
    expect(play(stopped, settle(stopped), paused(null)).effects).toEqual(NOTHING);
  });

  it("a held run replaced by a run in another cell reports no resume", () => {
    const { facts } = play(speaking(), paused("cell-a"), playRequested("cell-b", "b-1"));
    expect(step(facts, paused(null)).effects).toEqual(NOTHING);
  });

  it("[PINNED] replaying in the held cell reports a resume after the start", () => {
    const { facts } = play(speaking(), paused("cell-a"));
    const { effects } = play(facts, playRequested("cell-a", "a-1"), paused(null));
    expect(effects.filter((effect) => effect.type === "notifyRun")).toEqual([
      { type: "notifyRun", event: { type: "start", sessionId: "cell-a" } },
      RESUME,
    ]);
  });

  it("[PINNED] a held run that settles before its cell plays again still leaves a resume", () => {
    const stale = play(speaking(), paused("cell-a"), held({ underId: "a-2" }));
    expect(stale.effects).toEqual([PAUSE, { type: "stopPlayback" }]);
    const settled = step(stale.facts, settle(stale.facts)).facts;
    const { effects } = play(settled, playRequested("cell-a", "a-2"), paused(null));
    expect(effects.filter((effect) => effect.type === "notifyRun")).toEqual([
      { type: "notifyRun", event: { type: "start", sessionId: "cell-a" } },
      RESUME,
    ]);
  });
});

describe("event: cellStepped", () => {
  const cellStepped = (sessionId: string): RunEvent => ({ type: "cellStepped", sessionId });

  it("names the stepped cell, and touches neither the run nor the last-spoken cell", () => {
    const before = speaking();
    const { facts, effects } = step(before, cellStepped("cell-b"));
    expect(effects).toEqual(NOTHING);
    expect(facts.run).toBe(before.run);
    expect(view(facts)).toEqual({ ...view(before), steppedSessionId: "cell-b" });
  });

  it("stepping the same cell again changes nothing", () => {
    const before = step(speaking(), cellStepped("cell-b")).facts;
    expect(step(before, cellStepped("cell-b")).facts).toBe(before);
  });
});
