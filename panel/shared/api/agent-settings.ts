import { z } from "zod";

/**
 * API contract for the `/api/agent-settings` route family (`server/routes/agent-settings.ts`).
 * Request schemas: the server answers `400 { error: <first issue> }`. Responses are plain
 * interfaces; the browser never runs these schemas.
 */

// --- Request bodies ---

const MISSING_WRITE_FIELD = "Missing path or content";

/** POST /write — replaces the content of an existing file; an empty `content` empties it. */
export const writeSettingsBody = z.object(
  {
    path: z.string({ error: MISSING_WRITE_FIELD }).min(1, MISSING_WRITE_FIELD),
    content: z.string({ error: MISSING_WRITE_FIELD }),
  },
  { error: MISSING_WRITE_FIELD },
);
export type WriteSettingsBody = z.infer<typeof writeSettingsBody>;

const UNKNOWN_ACTION = "Unknown action";

/** POST /run-action — the `id` of a `WorkspaceAction`; the route refuses one it does not know. */
export const runActionBody = z.object(
  { action: z.string({ error: UNKNOWN_ACTION }) },
  { error: UNKNOWN_ACTION },
);
export type RunActionBody = z.infer<typeof runActionBody>;

// --- Responses ---

/** The body of a refused request. */
export interface AgentSettingsErrorResponse {
  error: string;
}

/** One configuration file of an agent; `size` and `modified` (ms) are absent when it does not exist. */
export interface SettingsFile {
  name: string;
  path: string;
  exists: boolean;
  size?: number;
  modified?: number;
  /** Set on the files the Settings page offers to edit. */
  editable?: boolean;
}

/** One entry of `GET /` — an agent with at least one configuration file on this machine. */
export interface AgentConfig {
  agent: string;
  icon: string;
  files: SettingsFile[];
}

/** `GET /read` */
export interface SettingsFileContent {
  path: string;
  content: string;
}

/** `POST /write` */
export interface SettingsWriteResponse {
  path: string;
  size: number;
  modified: number;
}

/**
 * One entry of `GET /actions` — a Workspace Action this workspace's own package.json defines.
 *
 * `id` is the stable handle the client posts back; `script` is the package script it maps to.
 * They differ where the button's name and the script's name have drifted apart (`init:claude` →
 * `setup:claude-code`), and they stay differing on purpose: renaming a package script changes
 * `script` alone and leaves every posted id untouched.
 */
export interface WorkspaceAction {
  id: string;
  script: string;
  label: string;
  description: string;
}

/** `POST /run-action` — also the body of its 500 and 504, with `ok: false`. */
export interface RunActionResponse {
  ok: boolean;
  output: string;
}
