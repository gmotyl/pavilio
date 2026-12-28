/**
 * Where an answer's closing `80/20` section starts. Speech and notifications
 * both cut here, so what is shown and what is spoken come from one heading.
 */
import { removeMarkers } from "./markers";
import { FENCE_RE, htmlBlockEnd, stripToSpeakableText } from "./strip";

/** A heading line: its level in group 1, its text in group 2. */
const HEADING_RE = /^ {0,3}(#{1,6})(?:[ \t]+(.*))?$/;
/**
 * A heading's closing `#`s. The lookbehind keeps a long run of spaces from
 * being tried again at each of its spaces.
 */
export const CLOSING_HASHES_RE = /(?<![ \t])[ \t]+#+[ \t]*$/;
const LIST_MARKER_RE = /^\s*(?:(?:[-*+]|\d+[.)])\s+)+/;
/** Splits after each line end, so the lines joined are the text again. */
const AFTER_LINE_END_RE = /(?<=\n|\r(?!\n))/;

export interface Heading {
  /** Index into the lines given. */
  line: number;
  level: number;
  /** As written, without its closing `#`s. */
  text: string;
}

/** The ATX headings of a markdown text that stand outside its code fences and HTML blocks. */
export function headingsOutsideCode(lines: readonly string[]): Heading[] {
  const headings: Heading[] = [];
  let openFence = "";
  let itemIndent = 0; // where the current list item's text starts, 0 outside an item

  let next = 0;
  while (next < lines.length) {
    const at = next;
    const line = lines[at];
    // An HTML block is taken in one step, so only its first line, a tag, is looked at below.
    next = (openFence ? null : htmlBlockEnd(lines, at)) ?? at + 1;

    if (openFence) {
      // Indentation counts from the item's text. FENCE_RE allows three spaces more; a deeper fence line is code.
      const [, fence = "", info = ""] = FENCE_RE.exec(line.slice(Math.min(itemIndent, line.search(/\S|$/)))) ?? [];
      // A shorter fence is content: that is how an answer quotes markdown with fences in it.
      if (fence.startsWith(openFence) && !info) openFence = "";
      continue;
    }

    const heading = HEADING_RE.exec(line);
    if (heading) {
      headings.push({ line: at, level: heading[1].length, text: (heading[2] ?? "").replace(CLOSING_HASHES_RE, "") });
    }
    const marker = LIST_MARKER_RE.exec(line);
    if (marker) itemIndent = marker[0].length;
    else if (/\S/.test(line.slice(0, itemIndent))) itemIndent = 0; // the item has ended
    const [, fence = "", info = ""] = FENCE_RE.exec(line.slice(itemIndent)) ?? [];
    // With backticks in its info, the line is an inline code span and opens nothing.
    if (!(fence.startsWith("`") && info.includes("`"))) openFence = fence;
  }
  return headings;
}

function isSectionHeading({ text }: Heading): boolean {
  return removeMarkers(stripToSpeakableText(text), { keepLiteralAsterisks: true }).trim() === "80/20";
}

/**
 * `section` is the last `80/20` heading outside a code fence and everything
 * under it; null when there is none. `body` is the text before it, so the two
 * joined are the markdown as given.
 */
export function splitAtSection(markdown: string): { body: string; section: string | null } {
  const lines = markdown.split(AFTER_LINE_END_RE);
  const headings = headingsOutsideCode(lines.map((line) => line.replace(/[\r\n]+$/, "")));
  const start = headings.filter(isSectionHeading).at(-1)?.line;
  if (start === undefined) return { body: markdown, section: null };

  return { body: lines.slice(0, start).join(""), section: lines.slice(start).join("") };
}
