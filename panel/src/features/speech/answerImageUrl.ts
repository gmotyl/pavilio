/**
 * Where the answer pane loads an image of an answer from.
 *
 * A source that names a local file (`/…` or `~/…`) is served by the panel's
 * server, which finds the file through the answer it was written in: the
 * answer's id and the source, as the markdown parser gives it, encoded once as
 * a query value. Every other source — `http(s)`, `data:`, a protocol-relative
 * `//host/…`, the panel's own `/api/…`, a relative path — is returned as written.
 */
export function answerImageUrl(utteranceId: string, src: string): string {
  const localFile = src.startsWith("~/") || (src.startsWith("/") && !src.startsWith("//") && !src.startsWith("/api/"));
  if (!localFile) return src;
  return `/api/speech/image?utterance=${encodeURIComponent(utteranceId)}&src=${encodeURIComponent(src)}`;
}
