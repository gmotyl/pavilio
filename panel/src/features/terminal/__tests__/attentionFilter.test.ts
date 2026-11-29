import { describe, expect, it } from "vitest";
import {
  attentionFilterKeep,
  attentionFilterWaveIds,
} from "../attentionFilter";
import type { ActivityState } from "../useTerminalActivityChannel";

const states: Record<string, ActivityState> = {
  A: "idle",
  B: "busy",
  C: "attention",
  D: "idle",
};
const activityOf = (id: string): ActivityState => states[id] ?? "idle";
const sessions = ["A", "B", "C", "D"].map((id) => ({ id }));

describe("attentionFilterKeep", () => {
  it("keeps busy and attention sessions in session order", () => {
    expect(attentionFilterKeep(sessions, "A", activityOf)).toEqual([
      "A",
      "B",
      "C",
    ]);
  });

  it("keeps the focused session even when idle", () => {
    expect(attentionFilterKeep(sessions, "D", activityOf)).toEqual([
      "B",
      "C",
      "D",
    ]);
  });

  it("a focused id outside the session list adds nothing", () => {
    expect(attentionFilterKeep(sessions, null, activityOf)).toEqual(["B", "C"]);
    expect(attentionFilterKeep(sessions, "Z", activityOf)).toEqual(["B", "C"]);
  });

  it("all idle and nothing focused keeps nothing", () => {
    expect(attentionFilterKeep(sessions, null, () => "idle")).toEqual([]);
  });
});

describe("attentionFilterWaveIds", () => {
  it("wave ids are the busy subset of keep", () => {
    expect(attentionFilterWaveIds(["A", "B", "C"], activityOf)).toEqual(["B"]);
  });
});
