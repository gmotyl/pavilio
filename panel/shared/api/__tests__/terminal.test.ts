import { describe, expect, it } from "vitest";
import { createSessionBody, reconnectLogBody, todoLink, updateSessionBody } from "../terminal";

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

  it("a malformed lenient field counts as omitted", () => {
    expect(
      createSessionBody.parse({ cwd: 5, name: null, project: [], runAsUser: {}, cols: "80", rows: true, extra: 1 }),
    ).toEqual({});
    expect(createSessionBody.parse({ cwd: 5, cols: 120, project: "acme" })).toEqual({ cols: 120, project: "acme" });
    expect(reconnectLogBody.parse({ sessionId: 1, stale: "no", cols: 80, trigger: 7 })).toEqual({
      cols: 80,
      trigger: 7,
    });
    for (const body of [undefined, [], "x", null]) {
      expect(reconnectLogBody.safeParse(body).success, JSON.stringify(body)).toBe(true);
    }
  });

  it("updateSessionBody names the field it refuses and ignores unknown ones", () => {
    const error = (body: unknown) => updateSessionBody.safeParse(body).error?.issues[0]?.message;
    expect(updateSessionBody.parse({ name: "api", color: "red" })).toEqual({ name: "api" });
    expect(updateSessionBody.parse({ name: "" })).toEqual({ name: "" });
    expect(error(undefined)).toBeUndefined();
    expect(error([])).toBeUndefined();
    expect(error({ name: 5 })).toBe("name must be a string");
    expect(error({ project: null })).toBe("Unknown or archived project");
  });
});
