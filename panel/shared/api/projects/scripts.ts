/**
 * API contract for `POST /api/projects/:name/scripts/:id/run` (`server/routes/scripts.ts`). The
 * path params are the whole request (no body).
 */

/** POST /:name/scripts/:id/run — `matched` is the script's `outputMatch` capture, when any. */
export interface RunScriptResponse {
  ok: boolean;
  output: string;
  durationMs: number;
  matched?: string;
}
