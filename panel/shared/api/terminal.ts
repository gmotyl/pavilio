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

/** The coding agents whose conversation a terminal session can be bound to and resumed. */
export const agentKind = z.enum(["claude", "codex", "opencode"], {
  error: "kind must be one of claude, codex, opencode",
});
export type AgentKind = z.infer<typeof agentKind>;

/**
 * A conversation id that is safe to type into a shell after an agent command: a shell-inert
 * alphabet, and an alphanumeric first character so it can never be read as an option (`-x`).
 * Real ids (Claude / codex UUIDs, opencode `ses_...`) all match.
 */
export const CONVERSATION_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;
export const CONVERSATION_ID_MAX = 200;

/**
 * PUT /sessions/:id/agent — the agent conversation running in a session, reported by its Stop
 * hook. `conversationId` is later typed into a shell as part of a resume command, so it is held
 * to a shell-inert alphabet; `cwd` is where that command must run.
 */
export const agentBindingBody = z.object(
  {
    kind: agentKind,
    conversationId: z
      .string({ error: "conversationId must be a string" })
      .regex(
        CONVERSATION_ID_RE,
        "conversationId must start with a letter or digit and contain only letters, digits, '_' and '-'",
      )
      .max(CONVERSATION_ID_MAX, "conversationId is too long"),
    cwd: z
      .string({ error: "cwd must be a string" })
      .regex(/^(\/|[A-Za-z]:[\\/])/, "cwd must be an absolute path"),
  },
  { error: "request body must be an object" },
);
export type AgentBinding = z.infer<typeof agentBindingBody>;

/**
 * The most ids one POST /restore takes. Far above any realistic session count
 * (the dialog preselects every saved session), yet still a bound on one request.
 */
export const RESTORE_IDS_MAX = 1000;

/** POST /restore — the snapshot session ids to recreate. */
export const restoreBody = z.object(
  {
    ids: z
      .array(z.string({ error: "ids must be strings" }), { error: "ids must be an array" })
      .max(RESTORE_IDS_MAX, "too many ids"),
  },
  { error: "request body must be an object" },
);
export type RestoreBody = z.infer<typeof restoreBody>;

/**
 * POST /restore — one entry of the response's `skipped` (the session was not
 * recreated) or `notes` (it was recreated, but something about it did not come
 * back: e.g. its agent was not resumed because the agent's cwd is gone).
 */
export interface RestoreIssue {
  id: string;
  reason: string;
}
