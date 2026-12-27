/**
 * The words on a system notification raised when a session starts wanting you.
 *
 * The title is the project, because with several projects open that is the
 * first thing you need to know. The body names the terminal (its published
 * title, else its session name) and then shows the 80/20 section of what the
 * agent last said, or previews its start when it has none, so the notification
 * carries the answer's gist rather than a bare "an agent finished".
 *
 * Both reuse the speech filter, `stripToSpeakableText`, and the speech
 * marker remover, `removeMarkers`, instead of a second stripper: one place
 * decides what of an answer is worth surfacing. The filter's removal sentinels
 * (`⟦code⟧`, `⟦table⟧`, …) are turned into a plain word in parentheses, so the
 * text still says what was skipped without showing the sentinel syntax.
 * Unlike speech, the text is read, so a literal `*` (`2 * 3`) is kept.
 */
import { removeMarkers } from "../speech/prepare";
import { FENCE_RE, htmlBlockEnd, SENTINEL, stripToSpeakableText } from "../speech/strip";

/**
 * Longest preview line, ellipsis included. Lock screens and notification
 * shades clip long bodies anyway; a bound we pick ourselves cuts on a word.
 */
export const MAX_PREVIEW_CHARS = 120;

/** Longest 80/20 section, line breaks and ellipsis included. */
export const MAX_SUMMARY_CHARS = 400;

const ELLIPSIS = "…";

export interface NotificationCopy {
  title: string;
  body: string;
  tag: string;
  data: { sessionId: string; project: string };
}

/**
 * The word each removal kind reads as on screen. Keyed by `SENTINEL`'s own
 * kinds, so adding a kind in `strip.ts` fails the type check here until it has
 * a word.
 */
const PLACEHOLDER: Readonly<Record<keyof typeof SENTINEL, string>> = {
  code: "(code)",
  table: "(table)",
  html: "(HTML)",
  image: "(image)",
  link: "(link)",
  expr: "(expression)",
};

/** Built from {@link SENTINEL} so the matched kinds cannot drift from it. */
const SENTINEL_RE = new RegExp(`⟦(${Object.keys(SENTINEL).join("|")})⟧`, "g");

function replaceSentinels(text: string): string {
  return text.replace(SENTINEL_RE, (_, kind: keyof typeof SENTINEL) => PLACEHOLDER[kind]);
}

/** An answer's markdown as plain text, its line breaks kept. */
function plainText(markdown: string): string {
  return replaceSentinels(removeMarkers(stripToSpeakableText(markdown), { keepLiteralAsterisks: true }));
}

/** Cuts `text` to `max` characters on a word boundary, ellipsis included. */
function truncate(text: string, max: number): string {
  if (text.length <= max) return text;

  const room = max - ELLIPSIS.length;
  let cut = text.slice(0, room);
  // Unless the bound falls exactly on a space or line break, back off to the last
  // one so no word is split. A single word longer than the bound is cut where it stands.
  if (!/\s/.test(text[room])) cut = cut.replace(/\s+\S*$/, "");
  return `${cut.trimEnd()}${ELLIPSIS}`;
}

/**
 * An answer reduced to one plain-text line for a preview: the system
 * notification's second line when the answer has no 80/20 section, and the
 * in-page answer alert's detail.
 */
export function answerPreview(utterance: string): string {
  return truncate(plainText(utterance).replace(/\s+/g, " ").trim(), MAX_PREVIEW_CHARS);
}

/** A heading line without its closing `#`s: its level in group 1, its text in group 2. */
const HEADING_RE = /^ {0,3}(#{1,6})(?:[ \t]+(.*))?$/;
const HEADING_LINE_RE = /^ {0,3}#{1,6}[ \t].*$/gm;
// The lookbehind keeps a long run of spaces from being tried again at each of its spaces.
const CLOSING_HASHES_RE = /(?<![ \t])[ \t]+#+[ \t]*$/;
const LIST_MARKER_RE = /^\s*(?:(?:[-*+]|\d+[.)])\s+)+/;

/** The markdown under the answer's last `80/20` heading, or "" when it has none. */
function summarySection(utterance: string): string {
  const lines = utterance
    .replace(/\r\n?/g, "\n")
    .replace(HEADING_LINE_RE, (heading) => heading.replace(CLOSING_HASHES_RE, ""))
    .split("\n");
  let section: string[] = [];
  let level = 0; // of the heading whose section is being read, 0 outside one
  let openFence = "";
  let itemIndent = 0; // where the current list item's text starts, 0 outside an item

  let next = 0;
  while (next < lines.length) {
    const start = next;
    const line = lines[start];
    // An HTML block is taken in one step, so only its first line, a tag, is looked at below.
    next = (openFence ? null : htmlBlockEnd(lines, start)) ?? start + 1;

    let heading: RegExpExecArray | null = null;
    if (openFence) {
      // Indentation counts from the item's text. FENCE_RE allows three spaces more; a deeper fence line is code.
      const [, fence = "", info = ""] = FENCE_RE.exec(line.slice(Math.min(itemIndent, line.search(/\S|$/)))) ?? [];
      // A shorter fence is content: that is how an answer quotes markdown with fences in it.
      if (fence.startsWith(openFence) && !info) openFence = "";
    } else {
      heading = HEADING_RE.exec(line);
      const marker = LIST_MARKER_RE.exec(line);
      if (marker) itemIndent = marker[0].length;
      else if (/\S/.test(line.slice(0, itemIndent))) itemIndent = 0; // the item has ended
      const [, fence = "", info = ""] = FENCE_RE.exec(line.slice(itemIndent)) ?? [];
      // With backticks in its info, the line is an inline code span and opens nothing.
      if (!(fence.startsWith("`") && info.includes("`"))) openFence = fence;
    }

    if (heading && plainText(heading[2] ?? "").trim() === "80/20") {
      section = [];
      level = heading[1].length;
      continue;
    }
    if (heading && heading[1].length <= level) level = 0;
    if (level) section.push(...lines.slice(start, next));
  }
  return section.join("\n");
}

/** The answer's 80/20 section as plain text, one line per point, or "" when there is nothing to show. */
function answerSummary(utterance: string): string {
  // Reduced whole, not line by line: a fence or a table is only recognised with all its lines.
  const lines = plainText(summarySection(utterance))
    .split("\n")
    // Control characters show nothing and take six bytes each in a push, whose size is limited.
    .map((line) => line.replace(/[\s\p{Cc}\p{Cs}]+/gu, " ").trim())
    // The reduction ends a list item with a period, also after bold text that has its own end mark.
    .map((line) => line.replace(/(?<!\.)([.!?:;…])\.$/, "$1"))
    // Drops blank lines and rules (`---`).
    .filter((line) => /[\p{L}\p{N}\p{S}]/u.test(line));
  return truncate(lines.join("\n"), MAX_SUMMARY_CHARS);
}

/**
 * What a terminal is called on a notification or an alert: its published
 * title, else its session name. Collapsed so a multi-line title stays one line.
 */
export function terminalLabel(session: { name: string; title?: string }): string {
  return (session.title?.trim() || session.name).replace(/\s+/g, " ");
}

export function notificationText(input: {
  session: { id: string; name: string; project: string; title?: string };
  latestUtterance?: string;
}): NotificationCopy {
  const { session, latestUtterance } = input;
  const heading = terminalLabel(session);
  const words = latestUtterance ? answerSummary(latestUtterance) || answerPreview(latestUtterance) : "";

  return {
    title: session.project,
    body: words ? `${heading}\n${words}` : heading,
    tag: session.id,
    data: { sessionId: session.id, project: session.project },
  };
}
