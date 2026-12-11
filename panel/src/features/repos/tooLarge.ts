/** Viewer copy for a file the server refused to read whole (413, or an untracked diff past its cap). */
export function tooLargeMessage(size: number | undefined): string {
  return size ? `This file is too large to display (${(size / 1024 / 1024).toFixed(1)} MB).` : "This file is too large to display.";
}

/** Byte size from a 413 `{ tooLarge, size }` body (an `ApiError.body`), or undefined when it isn't one. */
export function tooLargeSize(body: unknown): number | undefined {
  const size = body !== null && typeof body === "object" && "size" in body ? body.size : undefined;
  return typeof size === "number" ? size : undefined;
}
