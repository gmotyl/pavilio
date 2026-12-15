import { describe, expect, it } from "vitest";
import {
  matchesPrefix,
  projectUrl,
  readSections,
  stripPrefix,
  taskUrl,
  todoSection,
  TODO_PROJECT,
} from "../convention.js";

describe("todo convention", () => {
  it("todoSection uses the group, else the project name", () => {
    expect(TODO_PROJECT).toBe("Pavilio");
    expect(todoSection("pavilio", "workspace")).toBe("workspace");
    expect(todoSection("pavilio", null)).toBe("pavilio");
  });

  it("readSections lists group then project without duplicates", () => {
    expect(readSections("pavilio", "workspace")).toEqual(["workspace", "pavilio"]);
    expect(readSections("pavilio", null)).toEqual(["pavilio"]);
    expect(readSections("pavilio", "pavilio")).toEqual(["pavilio"]);
  });

  it("matchesPrefix accepts [project] and Project: case-insensitively", () => {
    expect(matchesPrefix("[pavilio] A", "pavilio")).toBe(true);
    expect(matchesPrefix("[Pavilio] A", "pavilio")).toBe(true);
    expect(matchesPrefix("Pavilio: A", "pavilio")).toBe(true);
    expect(matchesPrefix("pavilio: A", "pavilio")).toBe(true);
  });

  it("matchesPrefix rejects a longer project name and a mid-title marker", () => {
    expect(matchesPrefix("[pavilio-x] A", "pavilio")).toBe(false);
    expect(matchesPrefix("pavilio A", "pavilio")).toBe(false);
    expect(matchesPrefix("A [pavilio]", "pavilio")).toBe(false);
    expect(matchesPrefix("pavilio-x: A", "pavilio")).toBe(false);
  });

  it("stripPrefix returns the trimmed title after the prefix", () => {
    expect(stripPrefix("[pavilio] A", "pavilio")).toBe("A");
    expect(stripPrefix("[Pavilio]   A  ", "pavilio")).toBe("A");
    expect(stripPrefix("Pavilio: A", "pavilio")).toBe("A");
    expect(stripPrefix("Other title", "pavilio")).toBe("Other title");
  });

  it("taskUrl builds the app.todoist.com task link", () => {
    expect(taskUrl("123")).toBe("https://app.todoist.com/app/task/123");
  });

  it("projectUrl links the write section's Todoist project", () => {
    expect(projectUrl("6Jf8VQXxpwv56VQ7")).toBe("https://app.todoist.com/app/project/6Jf8VQXxpwv56VQ7");
  });
});
