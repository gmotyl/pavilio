/**
 * A run speaks one part of an answer: the machine's half of it, facts and an
 * event in, facts and effects out. No React, no player.
 */
import { describe, expect, it } from "vitest";
import { prepare } from "../prepare";
import { partRange, type RunPart } from "../runPart";
import { type Event, type Facts, initialFacts, step } from "../speechHostMachine";

const ANSWER = prepare("One.\n\nTwo.\n\n## 80/20\n\nShort.\n\nDone.");
const HEARD = [{ type: "finishUtterance", sessionId: "cell-a", utteranceId: "a-1" }];

const play = (part: RunPart, fromUnit = 0): Event => ({
  type: "playRequested",
  sessionId: "cell-a",
  utteranceId: "a-1",
  part,
  range: partRange(ANSWER, part),
  fromUnit,
});
const speaking = (part: RunPart): Facts => step(initialFacts, play(part)).facts;
const settle = (facts: Facts) => {
  if (!facts.run.current) throw new Error("no run is current");
  return step(facts, { type: "runSettled", runId: facts.run.current.runId });
};
const playback = (part: RunPart, fromUnit?: number) =>
  step(initialFacts, play(part, fromUnit)).effects.find(({ type }) => type === "startPlayback");

describe("a run of one part", () => {
  it("a body run ends before the 80/20 section and marks the answer heard", () => {
    expect(playback("body")).toMatchObject({ from: 0, to: 2, fromUnit: 0 });
    expect(settle(speaking("body")).effects).toEqual(HEARD);
  });

  it("a section run marks the answer heard at its last unit", () => {
    expect(playback("section")).toMatchObject({ from: 2, to: 4, fromUnit: 2 });
    expect(settle(speaking("section")).effects).toEqual(HEARD);
  });

  it("keeps its part and its range until it settles", () => {
    const before = speaking("body");
    expect(before.run.current).toMatchObject({ part: "body", range: { from: 0, to: 2 } });
    const stopped = step(before, { type: "stopRequested", sessionId: "cell-a", onlyOwnRun: false });
    expect(stopped.facts.run.current).toMatchObject({ part: "body", outcome: "stopped" });
    expect(stopped.facts.run.current?.range).toBe(before.run.current?.range);
  });

  it.each([
    ["body", 3, 1],
    ["section", 0, 2],
    ["section", 3, 3],
    ["whole", 3, 3],
  ] as const)("a %s run asked to start at unit %i starts at unit %i", (part, asked, start) => {
    expect(playback(part, asked)).toMatchObject({ fromUnit: start });
  });

  it.each<[string, Event]>([
    ["stopped", { type: "stopRequested", sessionId: "cell-a", onlyOwnRun: false }],
    ["refused", { type: "playbackFailed", sessionId: "cell-a", kind: "refused" }],
    ["failed", { type: "playbackFailed", sessionId: "cell-a", kind: "synthesis" }],
  ])("a body run that was %s is not heard", (_label, ending) => {
    expect(settle(step(speaking("body"), ending).facts).effects).toEqual([]);
  });

  it("a body run barged in on is not heard", () => {
    const body = speaking("body");
    const after = step(body, { ...play("whole"), sessionId: "cell-b" } as Event).facts;
    expect(step(after, { type: "runSettled", runId: body.run.current!.runId }).effects).toEqual([]);
  });
});
