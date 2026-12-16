import { z } from "zod";

/**
 * API contract for the parts of the `/api/terminal` route family
 * (`server/routes/terminal.ts`) that are validated. Request schemas: the server answers
 * `400 { error: <first issue> }`.
 */

/** The todo a task terminal belongs to; set at create, never changed, gone with the session. */
export const todoLink = z.object(
  {
    project: z.string({ error: "todo.project must be a string" }).min(1, "todo.project must not be empty"),
    taskId: z.string({ error: "todo.taskId must be a string" }).min(1, "todo.taskId must not be empty"),
  },
  { error: "todo must be an object" },
);
export type TodoLink = z.infer<typeof todoLink>;

/**
 * POST /sessions — only the validated fields; the rest of the body (`cwd`, `name`, `project`,
 * `runAsUser`, `cols`, `rows`) is read by the route as before. A missing body is allowed.
 */
export const createSessionBody = z
  .object({ todo: todoLink.optional() }, { error: "request body must be an object" })
  .optional();
export type CreateSessionBody = z.infer<typeof createSessionBody>;
