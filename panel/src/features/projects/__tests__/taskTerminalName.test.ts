import { describe, expect, it } from "vitest";
import { taskTerminalName } from "../taskTerminalName";

describe("taskTerminalName", () => {
  it("taskTerminalName cuts at 40 characters with an ellipsis", () => {
    const title = "a".repeat(30) + "b".repeat(30);
    expect(taskTerminalName(title, [])).toBe(`${"a".repeat(30)}${"b".repeat(10)}…`);
    expect(taskTerminalName("x".repeat(40), [])).toBe("x".repeat(40));
    expect(taskTerminalName("test task", [])).toBe("test task");
    expect(taskTerminalName("Rotate key", [], "? ")).toBe("? Rotate key");
  });

  it("taskTerminalName suffixes a taken name", () => {
    expect(taskTerminalName("test task", ["test task"])).toBe("test task (2)");
    expect(taskTerminalName("test task", ["test task", "test task (2)"])).toBe("test task (3)");
    expect(taskTerminalName("test task", ["test task (2)"])).toBe("test task");
    expect(taskTerminalName("Rotate key", ["? Rotate key"], "? ")).toBe("? Rotate key (2)");
    // The Ask prefix makes a different name from the Run one.
    expect(taskTerminalName("Rotate key", ["Rotate key"], "? ")).toBe("? Rotate key");
  });
});
