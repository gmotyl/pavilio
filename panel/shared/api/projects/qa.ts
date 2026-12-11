/**
 * API contract for `DELETE /api/projects/:project/qa/*path` (`server/routes/qa.ts`). The path
 * params are the whole request; success is an empty 204.
 */

/** DELETE /:project/qa/<stories|reviews|runs>/<name> — 204, no body. */
export type QaDeleteResponse = void;
