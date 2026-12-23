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

  it("leaving attention is published at once", () => {
    const h = track([
      { sessionId: "a", state: "attention", attentionSinceAt: START - 60_000 },
      { sessionId: "b", state: "attention", attentionSinceAt: START - 60_000 },
    ]);
    h.changes.length = 0;
    vi.advanceTimersByTime(1_000);
    h.emit("a", "idle");
    h.emit("b", "busy");
    // Busy still has to hold, so until then the session is idle.
    expect(h.changes).toEqual([
      { sessionId: "a", state: "idle", since: START + 1_000, initial: false },
      { sessionId: "b", state: "idle", since: START + 1_000, initial: false },
    ]);
    vi.advanceTimersByTime(2_000);
    expect(h.changes.slice(2)).toEqual([
      { sessionId: "b", state: "busy", since: START + 1_000, initial: false },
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

  it("a short busy between two stays in attention is never published", () => {
    const h = track([{ sessionId: "a", state: "attention", attentionSinceAt: START }]);
    h.changes.length = 0;
    h.emit("a", "busy");
    vi.advanceTimersByTime(1_000);
    h.emit("a", "attention");
    vi.advanceTimersByTime(20_000);
    expect(h.changes).toEqual([
      { sessionId: "a", state: "idle", since: START, initial: false },
      { sessionId: "a", state: "attention", since: START + 1_000, initial: false },
    ]);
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
