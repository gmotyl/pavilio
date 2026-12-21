import { createHash } from "crypto";

import { fencedLines } from "./fences";

/**
 * Line-level helpers for the bullet sections of a wiki's `open-questions.md` (`## Knowledge
 * candidates`, `## Group candidates`, `## Contradictions`): find a section, list its top-level
 * bullets with their indented sub-lines, hash a bullet into a stable id, drop bullets by line.
 * Headings and bullets inside fenced code are examples, never section boundaries or items.
 */

/** A heading of level 1 or 2 ends a `##` section. */
const isSectionEnd = (line: string) => /^#{1,2}\s/.test(line);
/** Only a top-level bullet is an item; indented lines belong to the bullet above them. */
const isItem = (line: string) => /^[-*]\s/.test(line);
const isContinuation = (line: string) => /^\s+\S/.test(line);
const isBlank = (line: string) => line.trim() === "";

/** `[start, end)` line range of the body under `heading`, or null when the heading is absent. */
export function sectionRange(lines: string[], heading: string): [number, number] | null {
  const fenced = fencedLines(lines);
  const at = lines.findIndex((l, i) => !fenced[i] && l.trimEnd() === heading);
  if (at === -1) return null;
  let end = at + 1;
  while (end < lines.length && (fenced[end] || !isSectionEnd(lines[end]))) end++;
  return [at + 1, end];
}

/**
 * 12 hex chars of sha256: the first occurrence of a line hashes the line alone (after `salt`); the
 * n-th repeat adds `#n`, so every identical line gets its own id.
 */
export function lineHash(line: string, occurrence: number, salt = ""): string {
  const input = salt + line.replace(/\r$/, "") + (occurrence > 0 ? `\n#${occurrence}` : "");
  return createHash("sha256").update(input).digest("hex").slice(0, 12);
}

/** Strip the indent every non-blank line shares (tabs count as one column, like spaces). */
function dedent(lines: string[]): string[] {
  const indent = Math.min(...lines.filter((l) => !isBlank(l)).map((l) => /^\s*/.exec(l)![0].length));
  return lines.map((l) => l.slice(indent));
}

export type SectionItem = {
  /** The bullet line, without a trailing `\r`. */
  line: string;
  /** How many identical bullet lines came before it in the same section. */
  occurrence: number;
  /**
   * Line indexes of the bullet and its indented sub-lines, blank lines between them included
   * (Markdown continuation); blank lines after the last sub-line are not part of the item.
   */
  indexes: number[];
  /** The sub-lines, right-trimmed and dedented by their common indent; inner blank lines are `""`. */
  details: string[];
};

/** Every top-level bullet under `heading`, in order; empty when the heading is absent. */
export function sectionItems(lines: string[], heading: string): SectionItem[] {
  const range = sectionRange(lines, heading);
  if (!range) return [];
  const fenced = fencedLines(lines);
  const items: SectionItem[] = [];
  const seen = new Map<string, number>();
  for (let i = range[0]; i < range[1]; i++) {
    if (fenced[i] || !isItem(lines[i])) continue;
    const line = lines[i].replace(/\r$/, "");
    const occurrence = seen.get(line) ?? 0;
    seen.set(line, occurrence + 1);
    const indexes = [i];
    for (let next = i + 1; next < range[1]; next++) {
      if (isBlank(lines[next])) continue;
      if (!isContinuation(lines[next])) break;
      // An indented line after blank lines continues the item, and so do those blank lines.
      while (i < next) indexes.push(++i);
    }
    const details = dedent(indexes.slice(1).map((at) => lines[at].replace(/\r$/, "").trimEnd()));
    items.push({ line, occurrence, indexes, details });
  }
  return items;
}

/** `- 2026-10-20 — rest` → `{date, rest}`; the date and its dash are optional. */
export function splitDated(line: string): { date: string | null; rest: string } {
  const rest = line.replace(/\r$/, "").replace(/^\s*[-*]\s+/, "");
  const dated = /^(\d{4}-\d{2}-\d{2})\s*(?:[—–:-]\s*)?/.exec(rest);
  return dated ? { date: dated[1], rest: rest.slice(dated[0].length) } : { date: null, rest };
}

/** The file text without the given line indexes. */
export function withoutLines(lines: string[], drop: Iterable<number>): string {
  const set = new Set(drop);
  return lines.filter((_, i) => !set.has(i)).join("\n");
}
