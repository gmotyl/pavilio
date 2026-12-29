import { describe, expect, it, vi } from "vitest";
import { createPlayhead, type PlayheadReading } from "../playhead";

const PROGRESS = { unitIndex: 1, unitTime: 2, unitDuration: 5 };
const DURATIONS: ReadonlyMap<number, number> = new Map([[0, 3]]);

const RANGE = { from: 0, to: 3 };

/** Cell `a` speaking, one unit measured, inside the second. */
const speaking = (over: Partial<PlayheadReading> = {}): PlayheadReading => ({
  progress: PROGRESS,
  unitDurations: DURATIONS,
  speakingSessionId: "a",
  ...over,
});

/** A playhead whose player was handed utterance `a1`. */
function handedA1() {
  const playhead = createPlayhead();
  playhead.handOver("a1", RANGE);
  return playhead;
}

describe("playhead", () => {
  it("progress is null for a cell that is not speaking", () => {
    const playhead = handedA1();
    expect(playhead.progressFor("a", "a1")).toBeNull();

    playhead.mirror(speaking());
    expect(playhead.progressFor("a", "a1")).toBe(PROGRESS);
    expect(playhead.progressFor("b", "b1")).toBeNull();
    // Not even one whose cursor names the very utterance being spoken.
    expect(playhead.progressFor("b", "a1")).toBeNull();
  });

  it("progress is null when the cursor is on another utterance", () => {
    const playhead = handedA1();
    playhead.mirror(speaking());

    expect(playhead.progressFor("a", "a2")).toBeNull();
    // A cell with nothing under its cursor has no other utterance to be on.
    expect(playhead.progressFor("a", null)).toBe(PROGRESS);
  });

  it("durations outlive the run they were measured in", () => {
    const playhead = handedA1();
    playhead.mirror(speaking());
    expect(playhead.durationsFor("a1")).toBe(DURATIONS);

    playhead.mirror(speaking({ progress: null, speakingSessionId: null }));
    expect(playhead.progressFor("a", "a1")).toBeNull();
    expect(playhead.durationsFor("a1")).toBe(DURATIONS);

    // Handed over but not speaking yet: the measurements are still a1's.
    playhead.handOver("a2", { from: 0, to: 2 });
    playhead.mirror(speaking({ progress: null, speakingSessionId: null }));
    expect(playhead.durationsFor("a1")).toBe(DURATIONS);
    expect(playhead.durationsFor("a2").size).toBe(0);
  });

  it("durations of another utterance read as the shared empty map", () => {
    const playhead = handedA1();
    const unmeasured = playhead.durationsFor("a1");
    expect(unmeasured.size).toBe(0);

    playhead.mirror(speaking());
    expect(playhead.durationsFor("a2")).toBe(unmeasured);
    expect(playhead.durationsFor(null)).toBe(unmeasured);
  });

  it("an unsubscribed listener is not told", () => {
    const playhead = handedA1();
    const seen: unknown[] = [];
    const kept = vi.fn(() => seen.push(playhead.progressFor("a", "a1")));
    const dropped = vi.fn();
    playhead.subscribe(kept);
    const unsubscribe = playhead.subscribe(dropped);

    playhead.mirror(speaking());
    unsubscribe();
    const later = { ...PROGRESS, unitTime: 3 };
    playhead.mirror(speaking({ progress: later }));

    expect(dropped).toHaveBeenCalledTimes(1);
    expect(kept).toHaveBeenCalledTimes(2);
    // Told after the new reading is in place, never before.
    expect(seen).toEqual([PROGRESS, later]);
  });

  it("the run's range is read exactly while its progress is", () => {
    const playhead = handedA1();
    expect(playhead.rangeFor("a", "a1")).toBeNull();

    playhead.mirror(speaking());
    // The very object: a snapshot for `useSyncExternalStore`.
    expect(playhead.rangeFor("a", "a1")).toBe(RANGE);
    expect(playhead.rangeFor("a", "a2")).toBeNull();
    expect(playhead.rangeFor("b", "a1")).toBeNull();

    // Handed over but not mirrored yet: the progress is still the old run's, and so is the range.
    const next = { from: 1, to: 3 };
    playhead.handOver("a1", next);
    expect(playhead.rangeFor("a", "a1")).toBe(RANGE);
    playhead.mirror(speaking());
    expect(playhead.rangeFor("a", "a1")).toBe(next);

    playhead.mirror(speaking({ progress: null, speakingSessionId: null }));
    expect(playhead.rangeFor("a", "a1")).toBeNull();
  });
});
