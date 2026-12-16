import { describe, expect, it } from "vitest";
import { createSessionBody, todoLink } from "../terminal";

/** The routes answer `400 { error: <first issue> }` for any body these schemas reject. */
describe("terminal request schemas", () => {
  it("todoLink requires a non-empty project and taskId", () => {
    expect(todoLink.safeParse({ project: "pavilio", taskId: "6j9g" }).success).toBe(true);
    for (const body of [
      {},
      { project: "pavilio" },
      { taskId: "6j9g" },
      { project: "", taskId: "6j9g" },
      { project: "pavilio", taskId: "" },
      { project: 1, taskId: "6j9g" },
      { project: "pavilio", taskId: 7 },
      "pavilio/6j9g",
      null,
      undefined,
    ]) {
      expect(todoLink.safeParse(body).success, JSON.stringify(body)).toBe(false);
    }
  });

  it("createSessionBody allows a missing body or todo and validates a present todo", () => {
    for (const body of [undefined, {}, { cwd: "/tmp", name: "x" }, { todo: { project: "pavilio", taskId: "6j9g" } }]) {
      expect(createSessionBody.safeParse(body).success, JSON.stringify(body)).toBe(true);
    }
    for (const body of [{ todo: {} }, { todo: { project: "pavilio" } }, { todo: "6j9g" }, { todo: null }, "body", 42]) {
      expect(createSessionBody.safeParse(body).success, JSON.stringify(body)).toBe(false);
    }
  });
});
