/**
 * Decides which files an image source in an answer may stand for. A file is
 * only ever a candidate when the source stands in the answer's own text, as
 * written or URL-decoded once. The match is by substring: the source may be
 * part of a longer string there, so this does not prove the agent wrote it
 * as a path of its own.
 */

/** `src` URL-decoded once, or undefined when it holds a malformed escape. */
function decodedOnce(src: string): string | undefined {
  try {
    return decodeURIComponent(src);
  } catch {
    return undefined;
  }
}

/** The absolute path a written form stands for, or undefined when it is refused. */
function resolveWritten(written: string, home: string | undefined): string | undefined {
  if (written.includes("\0")) return undefined;
  // The panel's own routes are served as they are, never read from disk here.
  if (written.startsWith("/api/")) return undefined;
  if (written.startsWith("/")) return written;
  if (written.startsWith("~/")) {
    if (!home || !home.startsWith("/")) return undefined;
    return home + written.slice(1);
  }
  return undefined;
}

/** Absolute paths to try, in order; empty when the answer does not name `src`. */
export function answerImageCandidates(
  text: string,
  src: string,
  home: string | undefined,
): string[] {
  // As written first: a folder name can hold a literal `%2F`, and decoding it
  // would point at another folder. The decoded form covers what the markdown
  // parser escaped itself, such as a space turned into `%20`.
  const candidates: string[] = [];
  for (const written of [src, decodedOnce(src)]) {
    if (written === undefined || written === "" || !text.includes(written)) continue;
    const path = resolveWritten(written, home);
    if (path !== undefined && !candidates.includes(path)) candidates.push(path);
  }
  return candidates;
}
