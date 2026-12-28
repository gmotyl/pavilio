/**
 * The two endings a user gives a run: Stop, which counts the answer as heard
 * and lets the autoplay queue go on, and Close, which empties that queue and
 * marks nothing. Facts and an event in, facts and effects out: no React, no DOM.
 */
import { describe, expect, it } from "vitest";
import type { AutoplayCell } from "../speechHostAutoplay";
import {
  type Effect,
  type Event,
  EVENT_TYPES,
  type Facts,
  initialFacts,
  step,
  view,
} from "../speechHostMachine";
import type { RunOutcome } from "../speechHostRun";
import { MAX_PENDING, MAX_PREVIOUS } from "../utteranceQueue";

const NOTHING: readonly Effect[] = [];
const DONE: Event = { type: "doneRequested" };
const CLOSE: Event = { type: "closeRequested" };
const SILENCE: Event = { type: "silenceChecked" };
const STOP_PLAYBACK: Effect = { type: "stopPlayback" };
const HEARD_A: Effect = { type: "markHeard", sessionId: "cell-a", utteranceId: "a-1" };
const END: Effect = { type: "notifyRun", event: { type: "end" } };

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

/** An autoplay cell owed these answers, oldest first, the cursor on the first. */
const cell = (sessionId: string, ids: readonly string[], heard: readonly string[] = []): AutoplayCell => ({
  sessionId,
  owed: ids.map((id, at) => ({ id, at })),
  underId: ids[0] ?? null,
  heardIds: new Set(heard),
});
const turn = (...cells: readonly AutoplayCell[]): Event => ({
  type: "autoplayTurn",
  cells,
  unlocked: true,
  part: "body",
});
const speak = (sessionId: string, utteranceId: string): Effect => ({
  type: "speak",
  sessionId,
  utteranceId,
  part: "body",
});
const paused = (pausedSessionId: string | null): Event => ({ type: "pausedChanged", pausedSessionId });
const run = (sessionId: string, utteranceId: string): Event => ({
  type: "playRequested",
  sessionId,
  utteranceId,
  part: "body",
  range: { from: 0, to: 3 },
  fromUnit: 0,
});
const settle = (facts: Facts): Event => {
  if (!facts.run.current) throw new Error("no run is current");
  return { type: "runSettled", runId: facts.run.current.runId };
};
const queued = (facts: Facts): string[] => facts.autoplay.queue.map(({ utteranceId }) => utteranceId);
const stamped = (facts: Facts, outcome: RunOutcome): Facts => ({
  ...facts,
  run: { ...facts.run, current: facts.run.current && { ...facts.run.current, outcome } },
});

const A1 = cell("cell-a", ["a-1"]);
const A1_HEARD = cell("cell-a", ["a-1"], ["a-1"]);
const B1 = cell("cell-b", ["b-1"]);
const NO_B = cell("cell-b", []);

/** Cells A and B in autoplay, A speaking `a-1`, nothing queued. */
const alone: Facts = play(
  initialFacts,
  { type: "autoplayCellsChanged", cells: [cell("cell-a", []), NO_B] },
  turn(A1, NO_B),
  run("cell-a", "a-1"),
).facts;
/** The same, with B's `b-1` queued behind it. */
const playing: Facts = step(alone, turn(A1, B1)).facts;
/** The same, held by the user. */
const held: Facts = step(playing, paused("cell-a")).facts;

const HOLDS = [
  ["playing", playing],
  ["paused", held],
] as const;

it("the fixtures are what they say", () => {
  expect(queued(alone)).toEqual([]);
  expect(queued(playing)).toEqual(["b-1"]);
  expect(held.run.heldSessionId).toBe("cell-a");
});

it("the drift gate's list has both events", () => {
  expect(EVENT_TYPES).toEqual(expect.arrayContaining(["doneRequested", "closeRequested"]));
});

describe("event: doneRequested", () => {
  it.each(HOLDS)("Stop marks the answer heard (%s)", (_label, before) => {
    const { facts, effects } = step(before, DONE);
    expect(facts.run.current).toEqual({ ...before.run.current, outcome: "done" });
    expect(effects).toEqual([STOP_PLAYBACK, HEARD_A]);
    expect(view(facts)).toBe(view(before));
  });

  it("Stop yields the turn to the queued answer", () => {
    const done = step(playing, DONE).facts;
    // What the host dispatches for the `speak` it is handed is a play.
    const pass = [turn(A1_HEARD, B1), run("cell-b", "b-1"), SILENCE];
    const { facts, effects } = play(done, settle(done), ...pass);
    expect(effects.filter(({ type }) => type !== "moveQueue")).toEqual([
      speak("cell-b", "b-1"),
      { type: "notifyRun", event: { type: "start", sessionId: "cell-b" } },
      expect.objectContaining({ type: "startPlayback", utteranceId: "b-1" }),
    ]);
    expect(queued(facts)).toEqual([]);
    expect(facts).toEqual(play(playing, settle(playing), ...pass).facts);
  });

  it("Stop from pause releases the queue", () => {
    expect(step(held, turn(A1, B1)).effects).toEqual(NOTHING);
    const done = step(held, DONE).facts;
    const { effects } = play(done, paused(null), settle(done), turn(A1_HEARD, B1));
    // The pause going away is no resume.
    expect(effects.filter(({ type }) => type !== "moveQueue")).toEqual([speak("cell-b", "b-1")]);
  });

  it("the settling that follows moves the cell's own queue on, and marks nothing again", () => {
    const done = step(playing, DONE).facts;
    expect(step(done, settle(done)).effects).toEqual([
      { type: "moveQueue", sessionId: "cell-a", command: "newest", from: "a-1" },
      { type: "moveQueue", sessionId: "cell-a", command: "next", from: "a-1" },
    ]);
  });

  it("with nothing queued, the end of the voice is reported once", () => {
    const done = step(alone, DONE).facts;
    const { facts, effects } = play(done, settle(done), turn(A1_HEARD, NO_B), SILENCE, SILENCE);
    expect(effects.filter(({ type }) => type !== "moveQueue")).toEqual([END]);
    expect(facts.run.current).toBeNull();
  });

  it("Stop with no run changes nothing", () => {
    const over = play(playing, settle(playing)).facts;
    for (const before of [initialFacts, over]) {
      const { facts, effects } = step(before, DONE);
      expect(facts).toBe(before);
      expect(effects).toEqual(NOTHING);
    }
  });

  it.each<RunOutcome>(["done", "stopped", "superseded", "refused", "failed"])(
    "changes nothing on a run already ending (%s)",
    (outcome) => {
      const before = stamped(playing, outcome);
      const { facts, effects } = step(before, DONE);
      expect(facts).toBe(before);
      expect(effects).toEqual(NOTHING);
    },
  );
});

describe("event: closeRequested", () => {
  it.each(HOLDS)("Close empties the autoplay queue and marks nothing heard (%s)", (_label, before) => {
    const closed = step(before, CLOSE);
    expect(closed.facts.run.current).toEqual({ ...before.run.current, outcome: "stopped" });
    expect(queued(closed.facts)).toEqual([]);
    expect(closed.effects).toEqual([STOP_PLAYBACK]);

    // Both answers are still owed and unheard, and neither gets another turn.
    const after = play(
      closed.facts,
      paused(null),
      settle(closed.facts),
      turn(A1, B1),
      SILENCE,
      turn(A1, B1),
    );
    expect(after.effects).toEqual([END]);
    expect(queued(after.facts)).toEqual([]);
  });

  it("Close leaves cells in autoplay", () => {
    const closed = step(playing, CLOSE).facts;
    expect([...closed.autoplay.records.keys()]).toEqual(["cell-a", "cell-b"]);
    const silent = play(closed, settle(closed), turn(A1, B1)).facts;
    // The next answer takes the cursor of its idle cell.
    expect(step(silent, turn(A1, cell("cell-b", ["b-2"]))).effects).toEqual([speak("cell-b", "b-2")]);
  });

  it("the dropped answers do not come back when their cell leaves autoplay and re-enters", () => {
    const closed = step(playing, CLOSE).facts;
    const { facts, effects } = play(
      closed,
      settle(closed),
      { type: "autoplayCellsChanged", cells: [A1] },
      turn(A1),
      { type: "autoplayCellsChanged", cells: [A1, B1] },
      turn(A1, B1),
    );
    expect(effects).toEqual(NOTHING);
    expect(queued(facts)).toEqual([]);
  });

  it("an answer whose run was cut loses the turn of the one behind it", () => {
    const backlog = cell("cell-a", ["a-1", "a-2"]);
    const cut = play(alone, turn(backlog, NO_B), run("cell-z", "z-1")).facts;
    expect([...cut.autoplay.cut]).toEqual([["cell-a", "a-1"]]);
    const closed = step(cut, CLOSE).facts;
    expect(closed.autoplay.cut.size).toBe(0);
    expect(play(closed, settle(closed), turn(backlog, NO_B)).effects).toEqual(NOTHING);
  });

  it("between two runs, still takes the queued answer's turn away", () => {
    const over = step(playing, settle(playing)).facts;
    const closed = step(over, CLOSE);
    expect(closed.effects).toEqual(NOTHING);
    expect(play(closed.facts, turn(A1_HEARD, B1), SILENCE).effects).toEqual([END]);
  });

  describe("a later answer behind a dropped one", () => {
    const over = (heard: readonly string[] = []) => cell("cell-b", ["b-2", "b-1", "b-3"], heard);
    /** `b-1` dropped; `b-2` took the cursor and speaks, with `b-3` queued behind both. */
    const later = (...between: readonly Event[]): Facts => {
      const closed = step(playing, CLOSE).facts;
      return play(
        closed,
        settle(closed),
        ...between,
        turn(A1, cell("cell-b", ["b-2", "b-1"])),
        run("cell-b", "b-2"),
        turn(A1, over()),
      ).facts;
    };
    const behindB1 = cell("cell-b", ["b-1", "b-3"], ["b-2"]);

    it("walks one step at a time to it", () => {
      const facts = later();
      expect([...facts.autoplay.dropped]).toEqual(["b-1"]);
      const stepped = play(facts, settle(facts), turn(A1, behindB1));
      expect(stepped.effects.slice(1)).toEqual([
        { type: "moveQueue", sessionId: "cell-b", command: "next", from: "b-1" },
      ]);
      expect(step(stepped.facts, SILENCE).effects).toEqual(NOTHING);
      expect(step(stepped.facts, turn(A1, cell("cell-b", ["b-3"]))).effects).toEqual([
        speak("cell-b", "b-3"),
      ]);
    });

    it("loses its turn once the dropped answer was played and that run failed", () => {
      const facts = later();
      const { effects } = play(
        facts,
        run("cell-b", "b-1"),
        { type: "playbackFailed", sessionId: "cell-b", kind: "synthesis" },
        { type: "runSettled", runId: facts.run.lastRunId + 1 },
        turn(A1, behindB1),
      );
      expect(effects.filter(({ type }) => type === "moveQueue" || type === "speak")).toEqual([]);
    });

    it("the dropped answer is forgotten when it was heard, or its cell left autoplay", () => {
      const facts = later();
      expect(step(facts, turn(A1, over(["b-1"]))).facts.autoplay.dropped.size).toBe(0);
      const left: Event = { type: "autoplayCellsChanged", cells: [A1] };
      expect(step(facts, left).facts.autoplay.dropped.size).toBe(0);
    });

    it("the dropped answer is forgotten once the cell's record let go of it", () => {
      const arrivals = Array.from({ length: MAX_PREVIOUS + 1 + MAX_PENDING }, (_, index) =>
        turn(A1, cell("cell-b", [`b-n${index}`])),
      );
      expect(later().autoplay.dropped.size).toBe(1);
      expect(later(...arrivals).autoplay.dropped.size).toBe(0);
    });
  });

  it("with no run and nothing queued, changes nothing", () => {
    const { facts, effects } = step(initialFacts, CLOSE);
    expect(facts).toBe(initialFacts);
    expect(effects).toEqual(NOTHING);
  });

  it("twice in a row, the second leaves the facts alone", () => {
    const closed = step(playing, CLOSE).facts;
    const again = step(closed, CLOSE);
    expect(again.facts).toBe(closed);
    expect(again.effects).toEqual([STOP_PLAYBACK]);
  });

  it("right after Stop, the queue is emptied and nothing follows", () => {
    const closed = play(playing, DONE, CLOSE).facts;
    expect(play(closed, settle(closed), turn(A1_HEARD, B1), SILENCE).effects).toEqual([END]);
  });
});

describe("the caller's own stop", () => {
  it("stopRequested still leaves the answer unheard", () => {
    const stopped = step(playing, { type: "stopRequested", sessionId: "cell-a", onlyOwnRun: false });
    expect(stopped.facts.run.current?.outcome).toBe("stopped");
    expect(stopped.effects).toEqual([STOP_PLAYBACK]);
    expect(stopped.facts.autoplay).toBe(playing.autoplay);
    // The queue goes on after it, as before.
    const { effects } = play(stopped.facts, settle(stopped.facts), turn(A1, B1));
    expect(effects).toEqual([speak("cell-b", "b-1")]);
  });
});
