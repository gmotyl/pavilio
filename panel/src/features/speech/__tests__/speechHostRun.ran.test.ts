/**
 * The record of answers that had a run (`RunFacts.ranIn`): what a release of
 * the cells' queues takes out of it, and what it must leave in.
 */
import { describe, expect, it } from "vitest";
import { type Event, type Facts, initialFacts, step } from "../speechHostMachine";
import type { CellWork } from "../speechHostSynthesis";
import { MAX_PENDING, MAX_PREVIOUS } from "../utteranceQueue";

/** The most answers one cell's queue holds. */
const REACH = MAX_PREVIOUS + 1 + MAX_PENDING;

function play(from: Facts, ...events: readonly Event[]): Facts {
  return events.reduce((facts, event) => step(facts, event).facts, from);
}

const playRequested = (sessionId: string, utteranceId: string): Event => ({
  type: "playRequested",
  sessionId,
  utteranceId,
  part: "whole",
  range: { from: 0, to: 3 },
  fromUnit: 0,
});
const settled = (runId: number): Event => ({ type: "runSettled", runId });
const cell = (queuedIds: readonly string[]): CellWork => ({
  queuedIds,
  heardIds: new Set(),
  mode: "off",
  newestIds: [],
});
const released = (cells: Record<string, readonly string[]>): Event => ({
  type: "workReleased",
  cells: new Map(Object.entries(cells).map(([sessionId, ids]) => [sessionId, cell(ids)])),
});
const ran = (facts: Facts): string[] => [...facts.run.ranIn.keys()];

describe("the record of answers that had a run", () => {
  it("holds no more than the cell's queue does, however many answers ran", () => {
    let facts = initialFacts;
    const queued: string[] = [];
    for (let i = 1; i <= REACH * 4; i += 1) {
      const id = `a-${i}`;
      queued.push(id);
      // The far end of the history falls off, as the queue's bound has it.
      if (queued.length > REACH) queued.shift();
      facts = play(facts, playRequested("cell-a", id), settled(i), released({ "cell-a": queued }));
      expect(facts.run.ranIn.size).toBeLessThanOrEqual(REACH);
    }
    expect(ran(facts)).toEqual(queued);
  });

  it("forgets an answer once its cell's queue has let go of it", () => {
    const facts = play(
      initialFacts,
      playRequested("cell-a", "a-1"),
      settled(1),
      released({ "cell-a": ["a-2"] }),
    );
    expect(ran(facts)).toEqual([]);
  });

  it("keeps an earlier answer its cell still holds, after newer answers ran", () => {
    const facts = play(
      initialFacts,
      playRequested("cell-a", "a-1"),
      settled(1),
      playRequested("cell-a", "a-2"),
      settled(2),
      playRequested("cell-b", "b-1"),
      settled(3),
      released({ "cell-a": ["a-3", "a-2", "a-1"], "cell-b": ["b-1"] }),
    );
    expect(ran(facts)).toEqual(["a-1", "a-2", "b-1"]);
  });

  it("keeps the answer being spoken, whatever the queues say", () => {
    const facts = play(initialFacts, playRequested("cell-a", "a-1"), released({}));
    expect(ran(facts)).toEqual(["a-1"]);
  });

  it("holds nothing for a cell that holds nothing", () => {
    const facts = play(
      initialFacts,
      playRequested("cell-a", "a-1"),
      settled(1),
      playRequested("cell-b", "b-1"),
      settled(2),
      released({ "cell-b": ["b-1"] }),
    );
    expect(ran(facts)).toEqual(["b-1"]);
  });

  it("an answer in another cell's queue under the same id is not this cell's", () => {
    const facts = play(
      initialFacts,
      playRequested("cell-a", "shared"),
      settled(1),
      released({ "cell-a": [], "cell-b": ["shared"] }),
    );
    expect(ran(facts)).toEqual([]);
  });

  it("a release never marks an answer that had no run", () => {
    const facts = play(initialFacts, released({ "cell-a": ["a-1", "a-2"] }));
    expect(ran(facts)).toEqual([]);
  });

  it("a release that takes nothing out hands back the very facts", () => {
    const before = play(initialFacts, playRequested("cell-a", "a-1"), settled(1));
    expect(step(before, released({ "cell-a": ["a-1"] })).facts).toBe(before);
  });

  it("a run the browser refused is still taken back", () => {
    const facts = play(initialFacts, playRequested("cell-a", "a-1"), {
      type: "playbackFailed",
      sessionId: "cell-a",
      kind: "refused",
    });
    expect(ran(facts)).toEqual([]);
  });
});

describe("event: runsReleased", () => {
  it("a run's end forgets the answer its cell's queue let go of meanwhile, and no other", () => {
    const ended: Event = { type: "runsReleased", cells: new Map([["cell-a", { queuedIds: ["a-2"] }]]) };
    const speaking = play(
      initialFacts,
      playRequested("cell-a", "a-2"),
      settled(1),
      playRequested("cell-a", "a-1"),
      released({ "cell-a": ["a-2"] }),
    );
    expect(ran(speaking)).toEqual(["a-2", "a-1"]);
    const after = play(speaking, settled(2), ended);
    expect(ran(after)).toEqual(["a-2"]);
    // Nothing more to drop: the facts are the same object, so nothing re-renders.
    expect(step(after, ended).facts).toBe(after);
  });
});
