import { describe, expect, it } from "vitest";
import { dueBody, progressBody } from "../todo";

/** The routes answer `400 { error: <first issue> }` for any body these schemas reject. */
describe("todo request schemas", () => {
  it("dueBody accepts today, tomorrow, none and rejects other days", () => {
    for (const day of ["today", "tomorrow", "none"]) {
      expect(dueBody.safeParse({ day }).success, day).toBe(true);
    }
    expect(dueBody.safeParse({ day: "none", dropRecurrence: true }).success).toBe(true);
    for (const body of [
      { day: "yesterday" },
      { day: "2026-12-16" },
      { day: "" },
      {},
      { day: "today", dropRecurrence: "yes" },
      null,
      undefined,
    ]) {
      expect(dueBody.safeParse(body).success, JSON.stringify(body)).toBe(false);
    }
  });

  it("progressBody requires a boolean on", () => {
    expect(progressBody.safeParse({ on: true }).success).toBe(true);
    expect(progressBody.safeParse({ on: false }).success).toBe(true);
    for (const body of [{}, { on: "true" }, { on: 1 }, { on: null }, null, undefined]) {
      expect(progressBody.safeParse(body).success, JSON.stringify(body)).toBe(false);
    }
  });
});
