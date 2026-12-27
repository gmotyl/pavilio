import type {
  CreateSessionBody,
  OsUser,
  PasteImageResponse,
  ReconnectLogBody,
  RestorableResponse,
  RestoreBody,
  RestoreResult,
  SessionMeta,
  UpdateSessionBody,
} from "../../../shared/api/terminal";
import { apiGet, apiPost, apiSend } from "./client";

/**
 * Typed client for the `/api/terminal` route family. Updating, closing and logging resolve to
 * `void` on any 2xx without reading the body; a refusal rejects with an `ApiError`.
 */

const BASE = "/api/terminal";

// Session ids go in as they are: the server hands out UUIDs.
const sessionUrl = (id: string) => `${BASE}/sessions/${id}`;

export const terminalApi = {
  sessions: (init?: { signal?: AbortSignal }) => apiGet<SessionMeta[]>(`${BASE}/sessions`, init),
  createSession: (body: NonNullable<CreateSessionBody>) => apiPost<SessionMeta>(`${BASE}/sessions`, body),
  /** Renames the session and/or moves it to another project. */
  updateSession: (id: string, patch: NonNullable<UpdateSessionBody>) =>
    apiSend(sessionUrl(id), patch, { method: "PATCH" }),
  closeSession: (id: string) => apiSend(sessionUrl(id), undefined, { method: "DELETE" }),
  osUsers: () => apiGet<OsUser[]>(`${BASE}/os-users`),
  /** The last run's saved sessions; none while any session is live. */
  restorable: () => apiGet<RestorableResponse>(`${BASE}/restorable`),
  restore: (ids: RestoreBody["ids"]) => apiPost<RestoreResult>(`${BASE}/restore`, { ids } satisfies RestoreBody),
  /** Multipart: `image` and `sessionId`. */
  pasteImage: (form: FormData) => apiPost<PasteImageResponse>(`${BASE}/paste-image`, form),
  logReconnect: (metric: ReconnectLogBody) => apiSend(`${BASE}/reconnect-log`, metric),
};
