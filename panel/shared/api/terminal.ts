import { z } from "zod";

/**
 * API contract for the `/api/terminal` route family (`server/routes/terminal.ts`). Request
 * schemas: the server answers `400 { error: <first issue> }`. Responses are plain interfaces;
 * the browser never runs these schemas.
 *
 * A lenient field of the wrong type counts as omitted, and unknown fields are ignored, so an
 * old client's request still works.
 */

const lenientString = z.string().optional().catch(undefined);
const lenientNumber = z.number().optional().catch(undefined);
const lenientBoolean = z.boolean().optional().catch(undefined);

/** Reads a body that is not a JSON object (an array, say) as a missing one. */
const objectOrMissing = (body: unknown) =>
  typeof body === "object" && body !== null && !Array.isArray(body) ? body : undefined;

// --- Request bodies ---

/** The todo a task terminal belongs to; set at create, never changed, gone with the session. */
export const todoLink = z.object(
  {
    project: z.string({ error: "todo.project must be a string" }).min(1, "todo.project must not be empty"),
    taskId: z.string({ error: "todo.taskId must be a string" }).min(1, "todo.taskId must not be empty"),
  },
  { error: "todo must be an object" },
);
export type TodoLink = z.infer<typeof todoLink>;

/** POST /sessions — every field but `todo` is lenient. A missing body creates a session with the defaults. */
export const createSessionBody = z
  .object(
    {
      /** Absent (or empty) opens the workspace root. */
      cwd: lenientString,
      name: lenientString,
      project: lenientString,
      /** Absent (or empty) falls back to the project's default user. */
      runAsUser: lenientString,
      cols: lenientNumber,
      rows: lenientNumber,
      todo: todoLink.optional(),
    },
    { error: "request body must be an object" },
  )
  .optional();
export type CreateSessionBody = z.infer<typeof createSessionBody>;

/** PATCH /sessions/:id — renames the session and/or moves it to another project. */
export const updateSessionBody = z.preprocess(
  objectOrMissing,
  z
    .object({
      name: z.string({ error: "name must be a string" }).optional(),
      project: z.string({ error: "Unknown or archived project" }).optional(),
    })
    .optional(),
);
export type UpdateSessionBody = z.infer<typeof updateSessionBody>;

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

/** The most tasks, and the most wake-ups, one report carries. */
const BACKGROUND_ITEMS_MAX = 50;
const TASK_COMMAND_MAX = 1000;

/**
 * The optional `backgroundWork` field of PUT /sessions/:id/agent: what a Claude session's agent
 * left running or scheduled when its turn ended. Kept out of `agentBindingBody` on purpose: the
 * binding is written to disk and sent to browsers, and a command can hold a secret.
 */
export const backgroundWorkField = z.object({
  tasks: z
    .array(z.object({ type: z.string(), command: z.string().max(TASK_COMMAND_MAX).optional() }))
    .max(BACKGROUND_ITEMS_MAX),
  /** `nextFireAt` is in epoch milliseconds. */
  wakeups: z.array(z.object({ nextFireAt: z.number() })).max(BACKGROUND_ITEMS_MAX),
});
export type BackgroundWork = z.infer<typeof backgroundWorkField>;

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
 * What produced a reconnect-log record. A closed enum, not free text: the whole value of
 * the log is being able to group by it.
 *
 * - `manual` — one deliberate reconnect: the disconnected badge, or the
 *   Reconnect control while nothing was disconnected (its repaint use).
 * - `manual-all` — one session inside a Reconnect-control fan-out. Kept apart
 *   from `manual` because a burst of eight would otherwise read as eight
 *   deliberate clicks, destroying the measure activation-driven recovery is
 *   judged by.
 * - `auto-activate` — reconnected because the user focused the session.
 * - `disconnect` — an attached session's socket died on its own.
 * - `auto-blank` — a blank-gated path reopened the session without being asked.
 * - `auto-return` — reopened because the user returned to the application
 *   (`visibilitychange`/`pageshow`/`online`) and found a CLOSED socket or none
 *   (ADR 0017); one still CONNECTING over a blank viewport is `auto-blank`.
 *   Kept apart from `manual` because returns used to be paid for with a
 *   Reconnect tap, and folding them back in would hide exactly the gesture
 *   this change removes.
 */
export type ReconnectTrigger =
  | "manual"
  | "manual-all"
  | "auto-activate"
  | "disconnect"
  | "auto-blank"
  | "auto-return";

/**
 * POST /reconnect-log — one metric, never refused: a malformed field is left out of the line.
 * `trigger` passes through as sent, since the log itself decides what an unknown one becomes.
 */
export const reconnectLogBody = z.preprocess(
  objectOrMissing,
  z
    .object({
      sessionId: lenientString,
      blankAtClick: lenientBoolean,
      wsReadyState: lenientNumber,
      pingMs: lenientNumber,
      frameMs: lenientNumber,
      cols: lenientNumber,
      rows: lenientNumber,
      stale: lenientBoolean,
      trigger: z.unknown().optional(),
    })
    .optional(),
);
/** The metric as a client sends it: the schema takes any `trigger`, a client only a known one. */
export type ReconnectLogBody = Omit<NonNullable<z.infer<typeof reconnectLogBody>>, "trigger"> & {
  trigger?: ReconnectTrigger;
};

// --- Responses ---

/** The body of a refused or failed request; `code`/`path` only for a `cwd` that is not on this machine. */
export interface TerminalErrorResponse {
  error: string;
  code?: string;
  path?: string;
}

/**
 * One live session: an entry of `GET /sessions` and the answer of `POST /sessions`. The server
 * sends some internal fields besides these; they are not part of the contract.
 */
export interface SessionMeta {
  id: string;
  name: string;
  project: string;
  cwd: string;
  pid: number;
  createdAt: string;
  /**
   * Volatile display state the process inside the PTY publishes about itself
   * through an OSC title sequence. NEVER an identifier: nothing is looked up,
   * stored or renamed by it, and it rides the session-list poll like any other
   * field. Absent until something in the terminal sets one.
   */
  title?: string;
  /** The todo this is a task terminal for; absent for a plain session. Never changes. */
  todo?: TodoLink;
  /** The account the session runs as, when that is not the panel owner. */
  runAsUser?: string;
  /** The agent conversation last reported in the session; absent until the first report. */
  agent?: AgentBinding;
}

/** One entry of `GET /os-users`. */
export interface OsUser {
  username: string;
}

/** One entry of `GET /start-dirs`. */
export interface StartDir {
  label: string;
  path: string;
}

/** One saved session, as the snapshot keeps it and the restore dialog offers it. */
export interface SnapshotSession {
  id: string;
  name: string;
  project: string;
  cwd: string;
  createdAt: string;
  title?: string;
  todo?: TodoLink;
  runAsUser?: string;
  agent?: AgentBinding;
}

/** `GET /restorable` — empty while any session is live. */
export interface RestorableResponse {
  sessions: SnapshotSession[];
}

/**
 * POST /restore — one entry of the response's `skipped` (the session was not
 * recreated) or `notes` (it was recreated, but something about it did not come
 * back: e.g. its agent was not resumed because the agent's cwd is gone).
 */
export interface RestoreIssue {
  id: string;
  reason: string;
}

/** `POST /restore`. */
export interface RestoreResult {
  sessions: SessionMeta[];
  /** Ids that were not recreated, each with why. */
  skipped: RestoreIssue[];
  /** Recreated sessions whose agent was not resumed, each with why. */
  notes: RestoreIssue[];
}

/** `POST /paste-image` — where the uploaded image was saved. */
export interface PasteImageResponse {
  path: string;
}

/** `PATCH` and `DELETE /sessions/:id`, and `POST /reconnect-log` (`ok: false` when the write failed). */
export interface OkResponse {
  ok: boolean;
}
