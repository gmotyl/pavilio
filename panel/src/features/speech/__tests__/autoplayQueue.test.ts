import { describe, expect, it } from "vitest";
import { dropSession, enqueue, next, type QueuedAnswer } from "../autoplayQueue";

const always = (): boolean => true;

/** The queue after these answers arrived in this order. */
const queueOf = (...entries: readonly QueuedAnswer[]): readonly QueuedAnswer[] =>
  entries.reduce<readonly QueuedAnswer[]>((queue, entry) => enqueue(queue, entry), []);

describe("autoplayQueue", () => {
  it("queue keeps arrival order and ignores duplicates", () => {
    const queue = queueOf(
      { sessionId: "b", utteranceId: "b1" },
      { sessionId: "c", utteranceId: "c1" },
      // The same arrival seen twice — a re-render, a re-broadcast — is one turn.
      { sessionId: "b", utteranceId: "b1" },
      { sessionId: "b", utteranceId: "b2" },
    );

    const first = next(queue, always);
    expect(first.turn).toEqual({ sessionId: "b", utteranceId: "b1" });
    const second = next(first.queue, always);
    expect(second.turn).toEqual({ sessionId: "c", utteranceId: "c1" });
    const third = next(second.queue, always);
    expect(third.turn).toEqual({ sessionId: "b", utteranceId: "b2" });
    expect(next(third.queue, always).turn).toBeNull();
  });

  it("next drops heads that are no longer unheard", () => {
    const queue = queueOf(
      { sessionId: "b", utteranceId: "b1" },
      { sessionId: "c", utteranceId: "c1" },
      { sessionId: "d", utteranceId: "d1" },
    );

    const heard = new Set(["b1"]);
    const unheard = (entry: QueuedAnswer): boolean => !heard.has(entry.utteranceId);

    const first = next(queue, unheard);
    expect(first.turn).toEqual({ sessionId: "c", utteranceId: "c1" });
    // The stale head is gone for good, not merely skipped this once.
    heard.clear();
    expect(first.queue).toEqual([{ sessionId: "d", utteranceId: "d1" }]);

    heard.add("d1");
    expect(next(first.queue, unheard)).toEqual({ turn: null, queue: [] });
  });

  it("dropSession removes every entry for that cell", () => {
    const queue = dropSession(
      queueOf(
        { sessionId: "b", utteranceId: "b1" },
        { sessionId: "c", utteranceId: "c1" },
        { sessionId: "b", utteranceId: "b2" },
      ),
      "b",
    );

    expect(queue).toEqual([{ sessionId: "c", utteranceId: "c1" }]);
    // A dropped utterance may be queued again: the guard is on what is queued.
    expect(enqueue(queue, { sessionId: "b", utteranceId: "b1" })).toHaveLength(2);
  });

  it("a newer answer takes over its cell's superseded entry in place", () => {
    const queue = queueOf(
      { sessionId: "a", utteranceId: "a1" },
      { sessionId: "b", utteranceId: "b1" },
      { sessionId: "c", utteranceId: "c1" },
    );
    // b2 replaced b1 under B's cursor, so B no longer owes b1; A still owes a1.
    const owed = new Set(["a1", "c1", "b2"]);
    const isOwed = (entry: QueuedAnswer): boolean => owed.has(entry.utteranceId);
    const withB = enqueue(queue, { sessionId: "b", utteranceId: "b2" }, isOwed);
    const withA = enqueue(withB, { sessionId: "a", utteranceId: "a2" }, isOwed);

    expect(withA.map((entry) => entry.utteranceId)).toEqual(["a1", "b2", "c1", "a2"]);
  });
});
