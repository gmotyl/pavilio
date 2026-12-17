import { ApiError } from "../../lib/api/client";

/**
 * A failed read's own message: for an error status, the body's `error` (else `HTTP <status>`);
 * for a rejected request or an unparsable body, the failure's message.
 */
export function failureMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * What a viewer shows when a `/api/files/read` request fails: `Not found (<status>)` for an error
 * answer, else the failure's own message (a rejected request, an unparsable body).
 */
export function readErrorMessage(error: unknown): string {
  if (error instanceof ApiError) return `Not found (${error.status})`;
  return failureMessage(error);
}
