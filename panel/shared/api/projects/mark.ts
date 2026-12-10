/**
 * API contract for `/api/projects/:project/mark` (`server/routes/mark.ts`). PUT takes a multipart
 * upload (`image`), checked by multer and a byte sniff, so there is no request schema. GET answers
 * the image itself, DELETE answers 204.
 */

/** PUT /:project/mark — the card's new `mark` value and a content hash for cache-busting. */
export interface MarkPutResponse {
  mark: string;
  hash: string;
}
