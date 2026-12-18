/** The longest todo title a task terminal's name keeps before it is cut with `…`. */
const MAX_TITLE = 40;

/**
 * The name of a task terminal for a todo titled `title` (prefix already stripped): `prefix`
 * (e.g. `💡 ` for Ask) plus the title cut to {@link MAX_TITLE} characters with `…`; when that
 * name is in `taken`, ` (2)`, ` (3)` … is appended until it is free.
 */
export function taskTerminalName(title: string, taken: string[], prefix = ""): string {
  // Code points, not UTF-16 units, so an emoji is never split in half.
  const chars = Array.from(title.trim());
  const base = `${prefix}${chars.length > MAX_TITLE ? `${chars.slice(0, MAX_TITLE).join("")}…` : chars.join("")}`;
  const used = new Set(taken);
  if (!used.has(base)) return base;
  let n = 2;
  while (used.has(`${base} (${n})`)) n++;
  return `${base} (${n})`;
}
