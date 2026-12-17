/**
 * The Columns view's pure rules: which due column a todo sits in, and what a drop on a column
 * asks the server to do.
 */

import type { TodoDay, TodoTask } from "../../../shared/api/todo";
import { localISODate } from "../time/dateLocal";

export type DueColumn = "overdue" | "today" | "tomorrow" | "future" | "other";

/** A datetime with a zone designator (`Z` or an offset): its calendar day is the local one. */
const ZONED_DATETIME = /T.*(?:Z|[+-]\d{2}:?\d{2})$/i;

/**
 * The `YYYY-MM-DD` day of a due date: zoned datetimes in local time, others (plain dates and
 * floating datetimes) as written — the same rule as the server's `dueMoment`.
 */
export function dueDay(date: string): string {
  if (ZONED_DATETIME.test(date)) {
    const parsed = new Date(date);
    if (!Number.isNaN(parsed.getTime())) return localISODate(parsed);
  }
  return date.slice(0, 10);
}

/** The `YYYY-MM-DD` after `day`, across month and year ends. */
function nextDay(day: string): string {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
}

/** The column of `task` on the local day `today` (`YYYY-MM-DD`); no due date is `other`. */
export function bucketOf(task: TodoTask, today: string): DueColumn {
  if (!task.due) return "other";
  const day = dueDay(task.due.date);
  if (day < today) return "overdue";
  if (day === today) return "today";
  if (day === nextDay(today)) return "tomorrow";
  return "future";
}

/**
 * What dropping `task` on `column` does: Today and Tomorrow move it to that day, Other removes
 * its date — after asking, for a recurring todo, since that ends the recurrence. Overdue and
 * Future take no drop, and neither does the column the todo already sits in (on today's clock).
 */
export function dropAction(
  task: TodoTask,
  column: DueColumn,
): { day: TodoDay } | "confirm-recurrence" | "refuse" {
  if (column === "overdue" || column === "future") return "refuse";
  if (bucketOf(task, localISODate()) === column) return "refuse";
  if (column === "other") return task.recurring ? "confirm-recurrence" : { day: "none" };
  return { day: column };
}
