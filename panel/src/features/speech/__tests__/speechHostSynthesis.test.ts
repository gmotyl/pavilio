/**
 * The synthesis region of the speech-host machine, tested as the pure function
 * it is: facts and an event in, facts and effects out. No synthesizer.
 */
import { describe, expect, it } from "vitest";
import { type Effect, type Event, type Facts, initialFacts, step, view } from "../speechHostMachine";
import type { CellWork, WarmEntry } from "../speechHostSynthesis";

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

/** Effects as short lines: `warm a-1#0 @1`, `promote a-1#1`, `abort @1`. */
const lines = (effects: readonly Effect[]): string[] =>
  effects.map((effect) => {
    switch (effect.type) {
      case "synthesize":
        return `${effect.tier} ${effect.utteranceId}#${effect.unit} @${effect.handle}`;
      case "promote":
        return `promote ${effect.utteranceId}#${effect.unit}`;
      case "abort":
        return `abort @${effect.handle}`;
      default:
        return effect.type;
    }
  });
const run = (from: Facts, ...events: readonly Event[]): string[] => lines(play(from, ...events).effects);

/** The newest, unheard, three-unit answer of an armed `cell-a`. */
const entry = (utteranceId: string, overrides: Partial<WarmEntry> = {}): WarmEntry => ({
  utteranceId,
  sessionId: "cell-a",
  at: 1,
  mode: "armed",
  newest: true,
  heard: false,
  unitCount: 3,
  preloadRange: { from: 0, to: overrides.unitCount ?? 3 },
  ...overrides,
});
const pass = (...entries: readonly WarmEntry[]): Event => ({ type: "warmingPass", entries });
const warmed = (handle: number, sessionId = "cell-a"): Event => ({
  type: "warmSettled",
  sessionId,
  handle,
});
const preloaded = (
  utteranceId: string,
  unit: number,
  handle: number,
  result: "landed" | "failed" | "aborted" = "landed",
): Event => ({ type: "preloadSettled", utteranceId, unit, handle, result });
const look = (sessionId: string | null): Event => ({ type: "cellLookedAt", sessionId });
/** What `cell-a` holds: armed, with `a-1` queued and newest. */
const released = (overrides: Partial<CellWork> = {}): Event => ({
  type: "workReleased",
  cells: new Map([
    ["cell-a", { queuedIds: ["a-1"], heardIds: new Set(), mode: "armed", newestIds: ["a-1"], ...overrides }],
  ]),
});
const pageWarm = (utteranceId: string, unit = 0, unitCount = 3): Event => ({
  type: "pageWarmRequested",
  utteranceId,
  sessionId: "doc:page",
  unit,
  unitCount,
});
const forgotten = (utteranceId: string): Event => ({ type: "utteranceForgotten", utteranceId });
const pageStopped = (utteranceId: string | null): Event => ({
  type: "pageStopped",
  sessionId: "doc:page",
  utteranceId,
});
const unmounted: Event = { type: "unmounted" };
const speak = (utteranceId: string): Event => ({
  type: "playRequested",
  sessionId: "cell-a",
  utteranceId,
  part: "whole",
  range: { from: 0, to: 3 },
  fromUnit: 0,
});
const preparing = (facts: Facts): string[] => [...view(facts).preparingSessionIds];

/** `a-1` warming on handle 1, its units 1 and 2 preloading on handle 2. */
const working = (): Facts => step(initialFacts, pass(entry("a-1"))).facts;

describe("event: warmingPass", () => {
  it("warms in list order, then preloads newest arrival first", () => {
    const { facts, effects } = step(
      initialFacts,
      pass(
        entry("a-1", { at: 1 }),
        entry("b-1", { sessionId: "cell-b", at: 3, mode: "autoplay" }),
        entry("c-1", { sessionId: "cell-c", at: 2 }),
      ),
    );
    expect(lines(effects)).toEqual([
      "warm a-1#0 @1", "warm b-1#0 @2", "warm c-1#0 @3",
      "preload b-1#1 @4", "preload b-1#2 @4",
      "preload c-1#1 @5", "preload c-1#2 @5",
      "preload a-1#1 @6", "preload a-1#2 @6",
    ]);
    expect(effects[1]).toMatchObject({ sessionId: "cell-b" });
    expect(preparing(facts)).toEqual(["cell-a", "cell-b", "cell-c"]);
  });

  it.each<[string, Partial<WarmEntry>]>([
    ["an off cell", { mode: "off" }],
    ["an older answer", { newest: false }],
    ["a heard answer", { heard: true }],
    ["a one-unit answer", { unitCount: 1 }],
  ])("only warms %s", (_label, overrides) => {
    expect(run(initialFacts, pass(entry("a-1", overrides)))).toEqual(["warm a-1#0 @1"]);
  });

  it("an answer without units requests nothing, and is not asked about again", () => {
    const { facts, effects } = step(initialFacts, pass(entry("a-1", { unitCount: 0 })));
    expect(effects).toEqual(NOTHING);
    expect(preparing(facts)).toEqual([]);
    expect(run(facts, pass(entry("a-1", { mode: "off" })))).toEqual([]);
  });

  it("the same pass again returns no effect and the same facts", () => {
    const before = working();
    const again = step(before, pass(entry("a-1")));
    expect(again.effects).toEqual(NOTHING);
    expect(again.facts).toBe(before);
    // A landed unit is not requested again either.
    expect(run(before, warmed(1), preloaded("a-1", 1, 2), pass(entry("a-1")))).toEqual([]);
  });

  it("arming a warmed cell preloads its remainder only", () => {
    const off = pass(entry("a-1", { mode: "off" }));
    expect(run(initialFacts, off, pass(entry("a-1")))).toEqual([
      "warm a-1#0 @1", "preload a-1#1 @2", "preload a-1#2 @2",
    ]);
  });

  it("clears the failed marks", () => {
    const { facts } = step(working(), preloaded("a-1", 1, 2, "failed"));
    expect([...facts.synthesis.failed]).toEqual(["a-1"]);
    expect(step(facts, pass()).facts.synthesis.failed.size).toBe(0);
  });

  it("leaves the facts handed in as they were", () => {
    const before = working();
    const copy = structuredClone(before);
    // Each on the very same facts: in a chain, later events would run on copies.
    for (const event of [
      pass(entry("a-2")),
      warmed(1),
      preloaded("a-1", 1, 2),
      preloaded("a-1", 1, 2, "failed"),
      look("cell-a"),
      released({ mode: "off" }),
      forgotten("a-1"),
      unmounted,
    ]) {
      step(before, event);
      expect(before, event.type).toEqual(copy);
    }
  });
});

describe("event: pageWarmRequested", () => {
  it("warms the unit the page starts at, once", () => {
    const { facts, effects } = play(initialFacts, pageWarm("doc-1", 2), pageWarm("doc-1", 0));
    expect(effects).toEqual([
      { type: "synthesize", handle: 1, tier: "warm", sessionId: "doc:page", utteranceId: "doc-1", unit: 2 },
    ]);
    expect(preparing(facts)).toEqual(["doc:page"]);
  });

  it("a unit the page does not have is not requested", () => {
    const { facts, effects } = step(initialFacts, pageWarm("doc-1", 3));
    expect(effects).toEqual(NOTHING);
    expect(preparing(facts)).toEqual([]);
  });
});

describe("event: warmSettled", () => {
  it("ends the cell's preparing state", () => {
    expect(preparing(step(working(), warmed(1)).facts)).toEqual([]);
  });

  it("a warm that a newer one replaced leaves the cell preparing until the newer lands", () => {
    const newer = step(working(), pass(entry("a-2", { mode: "off" }))).facts;
    const stale = step(newer, warmed(1));
    expect(stale.facts).toBe(newer);
    expect(preparing(stale.facts)).toEqual(["cell-a"]);
    expect(preparing(step(newer, warmed(3)).facts)).toEqual([]);
  });

  it("a warm called off because its answer was heard still ends the preparing state", () => {
    const { facts } = play(working(), released({ heardIds: new Set(["a-1"]) }));
    expect(preparing(facts)).toEqual(["cell-a"]);
    expect(preparing(step(facts, warmed(1)).facts)).toEqual([]);
  });

  it("one cell's warm says nothing about another's", () => {
    const { facts } = play(working(), pass(entry("b-1", { sessionId: "cell-b", mode: "off" })), warmed(1));
    expect(preparing(facts)).toEqual(["cell-b"]);
  });
});

describe("event: preloadSettled", () => {
  it.each(["landed", "aborted"] as const)("%s: no longer promotable, not failed, not asked again", (result) => {
    const { facts, effects } = step(working(), preloaded("a-1", 1, 2, result));
    expect(effects).toEqual(NOTHING);
    expect(facts.synthesis.failed.size).toBe(0);
    expect(run(facts, look("cell-a"))).toEqual(["promote a-1#2"]);
    expect(run(facts, pass(entry("a-1")))).toEqual([]);
  });

  it("failed: aborts the preloads and not the warm; the next pass requests every unit again", () => {
    const { facts, effects } = play(working(), preloaded("a-1", 1, 2), preloaded("a-1", 2, 2, "failed"));
    expect(lines(effects)).toEqual(["abort @2"]);
    expect(preparing(facts)).toEqual(["cell-a"]);
    expect(run(facts, look("cell-a"))).toEqual([]);
    expect(run(facts, pass(entry("a-1")))).toEqual(["preload a-1#1 @3", "preload a-1#2 @3"]);
  });

  it("a second failure on the same handle aborts nothing more", () => {
    const failures = [preloaded("a-1", 1, 2, "failed"), preloaded("a-1", 2, 2, "failed")];
    expect(run(working(), ...failures)).toEqual(["abort @2"]);
  });

  it("an aborted request settling late leaves the newer request alone", () => {
    const off = released({ mode: "off" });
    const again = play(working(), off, pass(entry("a-1"))).facts;
    const late = step(again, preloaded("a-1", 1, 2, "aborted"));
    expect(late.facts).toBe(again);
    expect(run(again, look("cell-a"))).toEqual(["promote a-1#1", "promote a-1#2"]);
  });

  it("a failure after its answer was released leaves no work behind", () => {
    const { facts, effects } = play(working(), released({ queuedIds: [] }), preloaded("a-1", 1, 2, "failed"));
    expect(lines(effects)).toEqual(["abort @2", "abort @1"]);
    expect(facts.synthesis.work.size + facts.synthesis.pending.size).toBe(0);
  });

  it("[PINNED] a late preload failure clears the newer request's mark", () => {
    const again = play(working(), released({ mode: "off" }), pass(entry("a-1"))).facts;
    const late = step(again, preloaded("a-1", 1, 2, "failed"));
    // The newer handle lives on and its units stay promotable ...
    expect(late.effects).toEqual(NOTHING);
    expect(run(late.facts, look("cell-a"))).toEqual(["promote a-1#1", "promote a-1#2"]);
    // ... but the unit is requested once more, on that same handle, and a handle
    // given out since is not given out again.
    const other = entry("b-1", { sessionId: "cell-b", mode: "off" });
    expect(run(late.facts, pass(entry("a-1"), other), pageWarm("doc-1"))).toEqual([
      "warm b-1#0 @4", "preload a-1#1 @3", "warm doc-1#0 @5",
    ]);
  });
});

describe("event: cellLookedAt", () => {
  it("promotes each pending unit once", () => {
    const first = step(working(), look("cell-a"));
    expect(lines(first.effects)).toEqual(["promote a-1#1", "promote a-1#2"]);
    const second = step(first.facts, look("cell-a"));
    expect(second.effects).toEqual(NOTHING);
    expect(second.facts).toBe(first.facts);
  });

  it.each([null, "cell-b"])("looking at %s promotes nothing", (sessionId) => {
    const before = working();
    const { facts, effects } = step(before, look(sessionId));
    expect(effects).toEqual(NOTHING);
    expect(facts).toBe(before);
  });

  it("units requested again after an abort are promoted again", () => {
    const { facts } = play(working(), look("cell-a"), released({ mode: "off" }), pass(entry("a-1")));
    expect(run(facts, look("cell-a"))).toEqual(["promote a-1#1", "promote a-1#2"]);
  });
});

describe("event: workReleased", () => {
  const superseded: Partial<CellWork> = { queuedIds: ["a-1", "a-2"], newestIds: ["a-2"] };

  it.each<[string, Partial<CellWork>, string | null, string[]]>([
    ["still wanted", {}, null, []],
    ["disarmed", { mode: "off" }, null, ["abort @2"]],
    ["disarmed while it is playing", { mode: "off" }, "a-1", ["abort @2"]],
    ["superseded", superseded, null, ["abort @2"]],
    ["superseded while it is playing", superseded, "a-1", []],
    ["superseded while another answer is playing", superseded, "a-2", ["abort @2"]],
    ["heard", { heardIds: new Set(["a-1"]) }, null, ["abort @2", "abort @1"]],
    ["heard while it is playing", { heardIds: new Set(["a-1"]) }, "a-1", ["abort @2", "abort @1"]],
    ["out of its queue", { queuedIds: ["a-2"] }, null, ["abort @2", "abort @1"]],
  ])("%s", (_label, cell, playing, expected) => {
    const before = playing === null ? working() : step(working(), speak(playing)).facts;
    const { facts, effects } = step(before, released(cell));
    expect(lines(effects)).toEqual(expected);
    if (expected.length === 0) expect(facts).toBe(before);
    // Once is enough: nothing is left to abort.
    expect(run(facts, released(cell))).toEqual([]);
  });

  it("a cell that is not listed holds nothing: its work is aborted", () => {
    expect(run(working(), { type: "workReleased", cells: new Map() })).toEqual(["abort @2", "abort @1"]);
  });

  it("a disarmed cell's units are requested again once it is armed, its warm is not", () => {
    const { facts } = step(working(), released({ mode: "off" }));
    expect(run(facts, pass(entry("a-1", { mode: "off" })))).toEqual([]);
    expect(run(facts, pass(entry("a-1")))).toEqual(["preload a-1#1 @3", "preload a-1#2 @3"]);
  });

  it("a released answer keeps its warm mark, and nothing else", () => {
    const { facts } = step(working(), released({ queuedIds: [] }));
    expect(run(facts, pass(entry("a-1", { mode: "off" })))).toEqual([]);
    expect(facts.synthesis.work.size + facts.synthesis.pending.size).toBe(0);
  });
});

describe("event: utteranceForgotten", () => {
  it("aborts its work and warms it afresh; the old warm landing late says nothing", () => {
    const { facts, effects } = play(initialFacts, pageWarm("doc-1"), forgotten("doc-1"), pageWarm("doc-1"));
    expect(lines(effects)).toEqual(["warm doc-1#0 @1", "abort @1", "warm doc-1#0 @2"]);
    expect(preparing(step(facts, warmed(1, "doc:page")).facts)).toEqual(["doc:page"]);
  });

  it("aborts the preloads too, and leaves other utterances alone", () => {
    const other = pass(entry("b-1", { sessionId: "cell-b" }));
    const { facts, effects } = play(step(working(), other).facts, forgotten("a-1"));
    expect(lines(effects)).toEqual(["abort @2", "abort @1"]);
    // The other cell's units stay pending, and its answer stays warmed.
    expect(run(facts, other, look("cell-b"))).toEqual(["promote b-1#1", "promote b-1#2"]);
    expect(run(facts, forgotten("b-1"))).toEqual(["abort @4", "abort @3"]);
  });

  it("an utterance never warmed changes nothing", () => {
    expect(step(initialFacts, forgotten("doc-1"))).toEqual({ facts: initialFacts, effects: [] });
  });
});

describe("event: pageStopped", () => {
  it("aborts the warm, ends the preparing state at once, and the next play warms afresh", () => {
    const { facts, effects } = play(initialFacts, pageWarm("doc-1"), pageStopped("doc-1"));
    expect(lines(effects)).toEqual(["warm doc-1#0 @1", "abort @1"]);
    expect(preparing(facts)).toEqual([]);
    expect(facts.synthesis).toEqual({ ...initialFacts.synthesis, lastHandle: 1 });
    expect(run(facts, warmed(1, "doc:page"), pageWarm("doc-1"))).toEqual(["warm doc-1#0 @2"]);
  });

  it("without an utterance, only ends the preparing state", () => {
    const { facts, effects } = play(step(initialFacts, pageWarm("doc-1")).facts, pageStopped(null));
    expect(effects).toEqual(NOTHING);
    expect(preparing(facts)).toEqual([]);
    expect(step(facts, pageStopped(null)).facts).toBe(facts);
  });
});

describe("event: unmounted", () => {
  it("aborts every handle, leaves the preparing cells, and a remount warms afresh", () => {
    const { facts } = step(working(), pass(entry("b-1", { sessionId: "cell-b", mode: "off" })));
    const gone = step(facts, unmounted);
    expect(lines(gone.effects)).toEqual(["abort @2", "abort @1", "abort @3"]);
    expect(view(gone.facts)).toBe(view(facts));
    // The aborted warms settle after the unmount, and say nothing.
    expect(step(gone.facts, warmed(1)).facts).toBe(gone.facts);

    const back = step(gone.facts, pass(entry("a-1")));
    expect(lines(back.effects)).toEqual(["warm a-1#0 @4", "preload a-1#1 @5", "preload a-1#2 @5"]);
    // The first mount's warm settles late: the red belongs to the second one.
    expect(preparing(step(back.facts, warmed(1)).facts)).toContain("cell-a");
    expect(preparing(step(back.facts, warmed(4)).facts)).toEqual(["cell-b"]);
  });
});

describe("the view", () => {
  it("keeps its reference unless the preparing cells change", () => {
    const before = working();
    const kept: Event[] = [
      pass(entry("a-1"), entry("a-2")),
      preloaded("a-1", 1, 2, "failed"),
      look("cell-a"),
      released({ queuedIds: [] }),
      forgotten("a-1"),
      warmed(9),
      pageStopped(null),
    ];
    for (const event of kept) expect(view(step(before, event).facts), event.type).toBe(view(before));
  });

  it("a run's own changes keep the preparing set", () => {
    const before = working();
    const after = step(before, speak("a-1")).facts;
    expect(view(after).preparingSessionIds).toBe(view(before).preparingSessionIds);
  });
});
