import { ApiError } from "../../lib/api/client";

/**
 * What a viewer shows when a `/api/files/read` request fails: `Not found (<status>)` for an error
 * answer, else the failure's own message (a rejected request, an unparsable body).
 */
export function readErrorMessage(error: unknown): string {
  if (error instanceof ApiError) return `Not found (${error.status})`;
  return error instanceof Error ? error.message : String(error);
}
