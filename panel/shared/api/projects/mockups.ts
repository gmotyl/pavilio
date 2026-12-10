/**
 * API contract for the `/api/projects/:project/mockups/…` endpoints (`server/routes/mockups.ts`).
 * `import` and `inspect` take a multipart upload (`files`, plus one `slugs` field per file on
 * import); multer keeps their checks, so there is no request schema here.
 */

/** One uploaded file's outcome; a failed one has an empty `relativePath` and an `error`. */
export interface MockupImportResult {
  name: string;
  relativePath: string;
  ok: boolean;
  error?: string;
}

/** POST /:project/mockups/import */
export interface MockupImportResponse {
  files: MockupImportResult[];
}

/** GET /:project/mockups/today — the server's local day, the prefix every import gets. */
export interface MockupTodayResponse {
  date: string;
}

/** POST /:project/mockups/inspect — external resources each file would load (0 when too large). */
export interface MockupInspectResponse {
  files: { name: string; externalCount: number }[];
}
