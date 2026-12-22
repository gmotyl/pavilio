/** Percent-encode each `/`-separated segment of a raw path, so `#`, `?` and `%` stay in the path. */
export function encodePathSegments(path: string): string {
  return path.split("/").map(encodeURIComponent).join("/");
}
