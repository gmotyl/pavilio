import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { trackSettledActivity, type SettledTransition } from "../settledActivity";
import type { ActivityEvent, ActivityState } from "../terminalActivity";

const START = 1_000_000;

// Mirrors terminalActivity: emit updates the record first, remove and addSilently publish
// nothing, and a snapshot's `at` is the time of asking, not the start of the state.
function track(found: Omit<ActivityEvent, "at">[] = []) {
  const records = new Map(found.map((r) => [r.sessionId, r]));
  const listeners = new Set<(ev: ActivityEvent) => void>();
  const changes: SettledTransition[] = [];
  const tracker = trackSettledActivity({
    getSnapshot: () => [...records.values()].map((r) => ({ ...r, at: Date.now() })),
    subscribe: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    onChange: (t) => changes.push(t),
  });
  return {
    tracker,
    changes,
    listeners,
    emit: (sessionId: string, state: ActivityState, attentionSinceAt?: number) => {
      const record = { sessionId, state, ...(attentionSinceAt ? { attentionSinceAt } : {}) };
      records.set(sessionId, record);
      listeners.forEach((fn) => fn({ ...record, at: Date.now() }));
    },
    // Also replaces an existing record, as remove followed by a re-create does.
    addSilently: (sessionId: string) => records.set(sessionId, { sessionId, state: "idle" }),
    remove: (sessionId: string) => records.delete(sessionId),
  };
}

/** At START + 10 s: one session found waiting at start, one whose attention settled later. */
function trackWaiting() {
  const h = track([{ sessionId: "found", state: "attention", attentionSinceAt: START - 60_000 }]);
  h.emit("settled", "attention", START);
  vi.advanceTimersByTime(10_000);
  h.changes.length = 0;
  const waiting = [
    { sessionId: "found", state: "attention", since: START - 60_000 },
    { sessionId: "settled", state: "attention", since: START },
  ];
  expect(h.tracker.snapshot()).toEqual(waiting);
  return { ...h, waiting };
}

describe("settled activity", () => {
  beforeEach(() => vi.useFakeTimers({ now: START }));
  afterEach(() => vi.useRealTimers());

  it("settles busy after 2 s and attention after 5 s", () => {
    const h = track();
    h.emit("a", "busy");
    vi.advanceTimersByTime(1_999);
    expect(h.changes).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(h.changes).toMatchObject([{ sessionId: "a", state: "busy", initial: false }]);

    h.emit("a", "attention");
    vi.advanceTimersByTime(4_999);
    expect(h.changes).toHaveLength(1);
    expect(h.tracker.snapshot()).toMatchObject([{ sessionId: "a", state: "busy" }]);
    vi.advanceTimersByTime(1);
    expect(h.changes).toHaveLength(2);
    expect(h.changes[1]).toMatchObject({ sessionId: "a", state: "attention", initial: false });
    expect(h.tracker.snapshot()).toMatchObject([{ sessionId: "a", state: "attention" }]);
  });

  it("a pause shorter than 5 s publishes nothing", () => {
    const h = track();
    h.emit("a", "busy");
    vi.advanceTimersByTime(2_000);
    h.emit("a", "attention");
    vi.advanceTimersByTime(4_999);
    h.emit("a", "busy");
    vi.advanceTimersByTime(20_000);
    expect(h.changes).toHaveLength(1);
    expect(h.tracker.snapshot()).toEqual([{ sessionId: "a", state: "busy", since: START }]);
  });

  it("busy shorter than 2 s publishes nothing and stays idle", () => {
    const h = track([{ sessionId: "a", state: "idle" }]);
    vi.advanceTimersByTime(10_000);
    h.emit("a", "busy");
    vi.advanceTimersByTime(1_999);
    expect(h.tracker.snapshot()).toEqual([{ sessionId: "a", state: "idle", since: START }]);
    h.emit("a", "idle");
    vi.advanceTimersByTime(20_000);
    expect(h.changes).toEqual([]);
    expect(h.tracker.snapshot()).toEqual([{ sessionId: "a", state: "idle", since: START }]);
  });

  it("a repeated event keeps the running timer and the start time", () => {
    const h = track();
    h.emit("a", "busy");
    vi.advanceTimersByTime(1_500);
    h.emit("a", "busy");
    vi.advanceTimersByTime(500);
    expect(h.changes).toEqual([{ sessionId: "a", state: "busy", since: START, initial: false }]);
  });

  it("busy for 2 s ends settled attention without an idle in between", () => {
    const h = trackWaiting();
    vi.advanceTimersByTime(1_000);
    h.emit("found", "busy");
    h.emit("settled", "busy");
    vi.advanceTimersByTime(1_999);
    expect(h.changes).toEqual([]);
    expect(h.tracker.snapshot()).toEqual(h.waiting);
    vi.advanceTimersByTime(1);
    const busy = { state: "busy", since: START + 11_000 };
    expect(h.changes).toEqual([
      { sessionId: "found", ...busy, initial: false },
      { sessionId: "settled", ...busy, initial: false },
    ]);
    expect(h.tracker.snapshot()).toEqual([
      { sessionId: "found", ...busy },
      { sessionId: "settled", ...busy },
    ]);
  });

  it("idle ends settled attention at once, also during a repaint", () => {
    const h = trackWaiting();
    h.emit("found", "idle");
    h.emit("settled", "busy");
    vi.advanceTimersByTime(1_000);
    h.emit("settled", "idle");
    const idle = [
      { sessionId: "found", state: "idle", since: START + 10_000, initial: false },
      { sessionId: "settled", state: "idle", since: START + 11_000, initial: false },
    ];
    expect(h.changes).toEqual(idle);
    vi.advanceTimersByTime(20_000);
    expect(h.changes).toEqual(idle);
  });

  it("output before attention has settled restarts its 5 s", () => {
    const h = track();
    h.emit("a", "busy");
    vi.advanceTimersByTime(2_000);
    h.changes.length = 0;
    h.emit("a", "attention", START + 2_000);
    vi.advanceTimersByTime(4_000);
    h.emit("a", "busy");
    vi.advanceTimersByTime(1_000);
    h.emit("a", "attention", START + 7_000);
    vi.advanceTimersByTime(4_999);
    expect(h.changes).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(h.changes).toEqual([
      { sessionId: "a", state: "attention", since: START + 7_000, initial: false },
    ]);
  });

  it("leaving busy for idle is published at once", () => {
    const h = track();
    h.emit("a", "busy");
    vi.advanceTimersByTime(3_000);
    h.emit("a", "idle");
    expect(h.changes[1]).toEqual({
      sessionId: "a",
      state: "idle",
      since: START + 3_000,
      initial: false,
    });
  });

  it("since is the start of the state, not the time it settled", () => {
    const h = track();
    h.emit("a", "busy");
    vi.advanceTimersByTime(10_000);
    h.emit("a", "attention", START + 9_000);
    vi.advanceTimersByTime(5_000);
    expect(h.changes.map((c) => c.since)).toEqual([START, START + 9_000]);
    vi.advanceTimersByTime(60_000);
    expect(h.tracker.snapshot()).toEqual([
      { sessionId: "a", state: "attention", since: START + 9_000 },
    ]);
  });

  it("states found at start are initial", () => {
    const h = track([
      { sessionId: "a", state: "attention", attentionSinceAt: START - 60_000 },
      { sessionId: "b", state: "busy" },
      { sessionId: "c", state: "idle" },
    ]);
    const a = { sessionId: "a", state: "attention", since: START - 60_000 };
    expect(h.changes).toEqual([{ ...a, initial: true }]);
    expect(h.tracker.snapshot()).toEqual([
      a,
      { sessionId: "b", state: "idle", since: START },
      { sessionId: "c", state: "idle", since: START },
    ]);

    // Busy has to hold even at start.
    vi.advanceTimersByTime(2_000);
    expect(h.changes[1]).toEqual({ sessionId: "b", state: "busy", since: START, initial: true });

    // A later stay in attention is a new one.
    h.emit("a", "idle");
    h.emit("a", "attention", START + 2_000);
    vi.advanceTimersByTime(5_000);
    expect(h.changes.at(-1)).toMatchObject({ sessionId: "a", state: "attention", initial: false });
  });

  it("a session first seen after start is idle until a state settles", () => {
    const h = track();
    vi.advanceTimersByTime(1_000);
    h.emit("a", "busy");
    h.addSilently("b");
    const idle = [
      { sessionId: "a", state: "idle", since: START + 1_000 },
      { sessionId: "b", state: "idle", since: START + 1_000 },
    ];
    expect(h.tracker.snapshot()).toEqual(idle);
    vi.advanceTimersByTime(500);
    expect(h.tracker.snapshot()).toEqual(idle);
    expect(h.changes).toEqual([]);
  });

  it("a vanished session leaves the snapshot", () => {
    const h = track();
    h.emit("a", "busy");
    h.emit("b", "busy");
    vi.advanceTimersByTime(1_000);
    h.remove("a");
    expect(h.tracker.snapshot()).toMatchObject([{ sessionId: "b" }]);
    h.remove("b"); // nobody asks before its timer ends
    vi.advanceTimersByTime(10_000);
    expect(h.changes).toEqual([]);
    expect(h.tracker.snapshot()).toEqual([]);
  });

  it("idle within the attention window publishes only idle", () => {
    const h = track();
    h.emit("a", "busy");
    vi.advanceTimersByTime(2_000);
    h.changes.length = 0;
    h.emit("a", "attention");
    vi.advanceTimersByTime(3_000);
    h.emit("a", "idle");
    vi.advanceTimersByTime(20_000);
    expect(h.changes).toEqual([
      { sessionId: "a", state: "idle", since: START + 5_000, initial: false },
    ]);
  });

  it("attention after a cancelled one has to hold for its own 5 s", () => {
    const h = track();
    h.emit("a", "busy");
    vi.advanceTimersByTime(2_000);
    h.emit("a", "attention");
    vi.advanceTimersByTime(3_000);
    h.emit("a", "idle");
    h.changes.length = 0;
    vi.advanceTimersByTime(1_000);
    h.emit("a", "attention");
    vi.advanceTimersByTime(4_999);
    expect(h.changes).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(h.changes).toEqual([
      { sessionId: "a", state: "attention", since: START + 6_000, initial: false },
    ]);
  });

  it("a repaint in settled attention publishes nothing and keeps its start time", () => {
    const h = trackWaiting();
    for (let i = 0; i < 3; i++) {
      for (const id of ["found", "settled"]) h.emit(id, "busy");
      vi.advanceTimersByTime(1_999);
      expect(h.tracker.snapshot()).toEqual(h.waiting);
      for (const id of ["found", "settled"]) h.emit(id, "attention", Date.now());
      vi.advanceTimersByTime(20_000);
      expect(h.tracker.snapshot()).toEqual(h.waiting);
    }
    expect(h.changes).toEqual([]);
  });

  it("busy after a cancelled one has to hold for its own 2 s", () => {
    const h = track([{ sessionId: "a", state: "attention", attentionSinceAt: START }]);
    h.emit("a", "busy");
    vi.advanceTimersByTime(1_000);
    h.emit("a", "attention");
    vi.advanceTimersByTime(500);
    h.changes.length = 0;
    h.emit("a", "busy");
    vi.advanceTimersByTime(1_999);
    expect(h.changes).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(h.changes).toEqual([
      { sessionId: "a", state: "busy", since: START + 1_500, initial: false },
    ]);
  });

  it("a session recreated as idle without an event does not settle into the pending state", () => {
    const h = track();
    h.emit("a", "busy");
    vi.advanceTimersByTime(2_000);
    h.changes.length = 0;
    h.emit("a", "attention");
    h.emit("b", "busy");
    vi.advanceTimersByTime(1_000);
    h.addSilently("a");
    h.addSilently("b");
    vi.advanceTimersByTime(20_000);
    // "a" was settled as busy, so it follows the source to idle; "b" never left idle.
    expect(h.changes).toEqual([
      { sessionId: "a", state: "idle", since: START + 7_000, initial: false },
    ]);
  });

  it("stop ends the subscription and the timers", () => {
    const h = track();
    h.emit("a", "busy");
    h.tracker.stop();
    expect(h.listeners.size).toBe(0);
    vi.advanceTimersByTime(10_000);
    expect(h.changes).toEqual([]);
  });
});
