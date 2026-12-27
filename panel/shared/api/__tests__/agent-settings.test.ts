import { describe, expect, it } from "vitest";
import { runActionBody, writeSettingsBody } from "../agent-settings";

/** The routes answer `400 { error: <first issue> }` for any body these schemas reject. */
const firstIssue = (result: { error?: { issues: { message: string }[] } }) => result.error?.issues[0]?.message;

describe("agent-settings request schemas", () => {
  it("writeSettingsBody requires a non-empty path and a string content, which may be empty", () => {
    for (const content of ["", "{}\n"]) {
      expect(writeSettingsBody.parse({ path: "/home/acme/a.json", content })).toEqual({
        path: "/home/acme/a.json",
        content,
      });
    }
    for (const body of [
      undefined,
      null,
      [],
      "text",
      {},
      { path: "/a" },
      { content: "x" },
      { path: "", content: "x" },
      { path: 5, content: "x" },
      { path: "/a", content: null },
      { path: "/a", content: 5 },
    ]) {
      expect(firstIssue(writeSettingsBody.safeParse(body)), JSON.stringify(body)).toBe("Missing path or content");
    }
  });

  it("runActionBody requires a string action", () => {
    expect(runActionBody.parse({ action: "setup" })).toEqual({ action: "setup" });
    for (const body of [undefined, null, [], "setup", {}, { action: 5 }, { action: ["setup"] }]) {
      expect(firstIssue(runActionBody.safeParse(body)), JSON.stringify(body)).toBe("Unknown action");
    }
  });
});
