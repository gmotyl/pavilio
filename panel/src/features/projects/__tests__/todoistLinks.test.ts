import { describe, expect, it } from "vitest";
import { todoistAddUrl, todoistTaskUrl } from "../todoistLinks";

describe("todoistLinks", () => {
  it("add opens the app's add view prefilled with the prefix, project and section", () => {
    const url = todoistAddUrl("pavilio", "workspace");
    expect(url.startsWith("todoist://addtask?content=")).toBe(true);
    const content = new URL(url).searchParams.get("content");
    expect(content).toBe("[pavilio]  #Pavilio /workspace ");
  });

  it("task opens one task in the app", () => {
    expect(todoistTaskUrl("6X7a b")).toBe("todoist://task?id=6X7a%20b");
  });
});
