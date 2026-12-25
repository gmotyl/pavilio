/**
 * Swipe order: the priority list a mobile swipe steps through — attention in
 * the visible session's project, other attention, busy, idle; global session
 * order inside each group; minimised sessions never take part.
 */
import { describe, expect, it } from "vitest";
import { sessionOrder, swipeOrder, swipeTarget } from "../swipeOrder";
import type { ActivityState } from "../useTerminalActivityChannel";
import type { SessionMeta } from "../useTerminalSessions";

function session(id: string, project: string): SessionMeta {
  return { id, name: id, project, cwd: "/", pid: 1, createdAt: "2026-12-06T00:00:00Z" };
}

function activity(states: Record<string, ActivityState>) {
  return (id: string): ActivityState => states[id] ?? "idle";
}

describe("swipeOrder", () => {
  it("same-project attention precedes other attention", () => {
    const sessions = [session("a", "other"), session("b", "mine"), session("v", "mine")];
    const order = swipeOrder({
      sessions,
      activityOf: activity({ a: "attention", b: "attention" }),
      minimisedIds: [],
      visibleId: "v",
    });
    expect(order).toEqual(["b", "a", "v"]);
  });

  it("attention, then busy, then idle", () => {
    const sessions = [session("i", "p"), session("b", "p"), session("a", "q")];
    const order = swipeOrder({
      sessions,
      activityOf: activity({ i: "idle", b: "busy", a: "attention" }),
      minimisedIds: [],
      visibleId: "i",
    });
    expect(order).toEqual(["a", "b", "i"]);
  });

  it("session order is kept inside a group", () => {
    const sessions = [
      session("b2", "p"),
      session("i1", "p"),
      session("b1", "p"),
      session("i2", "p"),
    ];
    const order = swipeOrder({
      sessions,
      activityOf: activity({ b1: "busy", b2: "busy" }),
      minimisedIds: [],
      visibleId: null,
    });
    expect(order).toEqual(["b2", "b1", "i1", "i2"]);
  });

  it("minimised sessions are dropped", () => {
    const sessions = [session("a", "p"), session("m", "p"), session("c", "p")];
    const order = swipeOrder({
      sessions,
      activityOf: activity({ m: "attention" }),
      minimisedIds: ["m"],
      visibleId: "a",
    });
    expect(order).toEqual(["a", "c"]);
  });

  it("no visible session ranks all attention together", () => {
    const sessions = [session("x", "p"), session("y", "q"), session("z", "p")];
    const states = activity({ x: "busy", y: "attention", z: "attention" });
    expect(
      swipeOrder({ sessions, activityOf: states, minimisedIds: [], visibleId: null }),
    ).toEqual(["y", "z", "x"]);
    expect(
      swipeOrder({ sessions, activityOf: states, minimisedIds: [], visibleId: "gone" }),
    ).toEqual(["y", "z", "x"]);
  });
});

describe("sessionOrder", () => {
  it("keeps session order and drops minimised sessions", () => {
    const sessions = [session("c", "p"), session("m", "p"), session("a", "p")];
    expect(sessionOrder({ sessions, minimisedIds: ["m"] })).toEqual(["c", "a"]);
  });
});

describe("swipeTarget", () => {
  it("next wraps from last to first and previous from first to last", () => {
    const order = ["a", "b", "c"];
    expect(swipeTarget(order, "a", "next")).toBe("b");
    expect(swipeTarget(order, "c", "previous")).toBe("b");
    expect(swipeTarget(order, "c", "next")).toBe("a");
    expect(swipeTarget(order, "a", "previous")).toBe("c");
  });

  it("single and empty orders", () => {
    expect(swipeTarget(["a"], "a", "next")).toBe("a");
    expect(swipeTarget(["a"], "a", "previous")).toBe("a");
    expect(swipeTarget([], "a", "next")).toBeNull();
    expect(swipeTarget([], null, "previous")).toBeNull();
  });

  it("unknown fromId enters at the ends", () => {
    const order = ["a", "b", "c"];
    expect(swipeTarget(order, "zz", "next")).toBe("a");
    expect(swipeTarget(order, "zz", "previous")).toBe("c");
    expect(swipeTarget(order, null, "next")).toBe("a");
    expect(swipeTarget(order, null, "previous")).toBe("c");
  });
});
