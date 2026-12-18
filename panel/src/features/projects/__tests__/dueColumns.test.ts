import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TodoTask } from "../../../../shared/api/todo";
import { bucketOf, dropAction } from "../dueColumns";

const TODAY = "2026-12-16";

function task(due?: string, recurring = false): TodoTask {
  return {
    id: "1",
    title: "t",
    description: "",
    ...(due ? { due: { date: due, isOverdue: false, isToday: false } } : {}),
    recurring,
    priority: 4,
    commentCount: 0,
    section: "",
    labels: [],
    url: "https://app.todoist.com/app/task/1",
    scope: "project",
  };
}

describe("bucketOf", () => {
  it("bucketOf puts each due day in its column", () => {
    expect(bucketOf(task("2026-12-15"), TODAY)).toBe("overdue");
    expect(bucketOf(task("2026-12-16T14:00:00"), TODAY)).toBe("today");
    expect(bucketOf(task("2026-12-17"), TODAY)).toBe("tomorrow");
    expect(bucketOf(task("2026-12-22"), TODAY)).toBe("future");
    expect(bucketOf(task(), TODAY)).toBe("other");
    // Tomorrow across a month and a year boundary.
    expect(bucketOf(task("2027-01-01"), "2026-12-31")).toBe("tomorrow");
  });
});

describe("dropAction", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 16, 9, 0));
  });
  afterEach(() => vi.useRealTimers());

  it("dropAction maps today, tomorrow and other to days", () => {
    expect(dropAction(task("2026-12-15"), "today")).toEqual({ day: "today" });
    expect(dropAction(task("2026-12-22"), "tomorrow")).toEqual({ day: "tomorrow" });
    expect(dropAction(task("2026-12-16T14:00:00"), "other")).toEqual({ day: "none" });
  });

  it("dropAction asks before dropping a recurring todo on other", () => {
    expect(dropAction(task("2026-12-22", true), "other")).toBe("confirm-recurrence");
    // Recurring todos still move between days without asking.
    expect(dropAction(task("2026-12-22", true), "today")).toEqual({ day: "today" });
  });

  it("dropAction refuses overdue, future and the own column", () => {
    expect(dropAction(task("2026-12-17"), "overdue")).toBe("refuse");
    expect(dropAction(task("2026-12-17"), "future")).toBe("refuse");
    expect(dropAction(task("2026-12-16"), "today")).toBe("refuse");
    expect(dropAction(task("2026-12-17"), "tomorrow")).toBe("refuse");
    expect(dropAction(task(), "other")).toBe("refuse");
  });
});
