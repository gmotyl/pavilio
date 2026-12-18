import { z } from "zod";

/**
 * API contract for the `/api/todo` route family (`server/routes/todo.ts`), per the pavilio-todo
 * convention. Task routes act only on a todo of the project's read set (404 otherwise); a
 * rejected Todoist key answers 401 `{ status: "rejected" }`.
 *
 * Request schemas: the server answers `400 { error: <first issue> }`. Responses are plain
 * interfaces; the browser never runs these schemas.
 */

// --- Request bodies ---

/** The day a todo is moved to; `none` removes its date. */
export type TodoDay = "today" | "tomorrow" | "none";

/**
 * POST /:project/tasks/:id/due — `none` on a recurring todo also needs `dropRecurrence`,
 * since removing the date ends the recurrence.
 */
export const dueBody = z.object(
  {
    day: z.enum(["today", "tomorrow", "none"], { error: 'day must be "today", "tomorrow" or "none"' }),
    dropRecurrence: z.boolean({ error: "dropRecurrence must be a boolean" }).optional(),
  },
  { error: "request body must be an object" },
);
export type DueBody = z.infer<typeof dueBody>;

/** POST /:project/tasks/:id/progress — adds (`on: true`) or removes the `in-progress` label. */
export const progressBody = z.object(
  { on: z.boolean({ error: "on must be a boolean" }) },
  { error: "request body must be an object" },
);
export type ProgressBody = z.infer<typeof progressBody>;

/** The personal label that marks a todo as being worked on. */
export const IN_PROGRESS_LABEL = "in-progress";

// --- Responses ---

/** One todo row; in `GET /:project` a project todo's title is already prefix-stripped. */
export interface TodoTask {
  id: string;
  title: string;
  description: string;
  /**
   * `date` is Todoist's value as sent; `time` (local `HH:MM`) is present only for a datetime:
   * zoned ones in local time, floating ones as written. `string` is Todoist's human due text
   * (e.g. "every week"), carried for a recurring todo.
   */
  due?: { date: string; time?: string; string?: string; isOverdue: boolean; isToday: boolean };
  /** Whether the due repeats; moving it keeps the recurrence, removing it ends it. */
  recurring: boolean;
  /** UI numbering: 1 is the highest (API priority 4). */
  priority: 1 | 2 | 3 | 4;
  commentCount: number;
  /** The Todoist section the task was read from. */
  section: string;
  /**
   * Todoist labels, in Todoist order; `color` is the personal label's hex colour, absent for
   * a label without one (e.g. shared) or when the labels lookup failed.
   */
  labels: { name: string; color?: string }[];
  url: string;
  /**
   * `project`: the project's own todo. `group`: in the group section with no live project's
   * prefix — listed for every group member, claimable with `POST /:project/tasks/:id/claim`.
   */
  scope: "project" | "group";
}

/** One comment of `GET /:project/tasks/:id/comments`. */
export interface TodoComment {
  /** The author's name, absent when Todoist could not resolve it. */
  author?: string;
  postedAt: string;
  content: string;
}

/** `GET /:project`. */
export type TodoListResponse =
  | {
      status: "ok";
      writeSection: string;
      /** The Todoist link for the write section (its Todoist project). */
      sectionUrl: string;
      sections: string[];
      tasks: TodoTask[];
      warning?: string;
    }
  | { status: "unconfigured" }
  | { status: "rejected" };

/** `GET /:project/tasks/:id/comments`. */
export type TodoCommentsResponse = TodoComment[];
