import type { PrFilter, PrFilterPreset } from "../../preferences/declarations";
import type { PullRequest } from "../../../server/lib/prs/provider";

export type PresetCounts = Record<PrFilterPreset, number>;

export interface PrSearchResult {
  /** The PRs under filter and text, in display order. */
  prs: PullRequest[];
  /** Each preset's count under the same repo, author and text. */
  counts: PresetCounts;
  /** All PRs matching the text, minus `prs`; 0 when the text is blank. */
  outside: number;
}

/** The parsed search text: what to look for in the number, and in the title and branch. */
export interface PrQuery {
  /** Digits a PR number must start with; null when the text is not a number. */
  digits: string | null;
  /** Finds the text in a title or branch; null when only numbers are searched. */
  pattern: RegExp | null;
}

/** Start and end offsets of a matching fragment, as `slice` takes them. */
export type MatchRange = readonly [start: number, end: number];

/** Where a PR matches; null for a part that does not. */
export interface PrMatch {
  /** Offsets into the bare digits, without the forge's `#` or `!`. */
  number: MatchRange | null;
  title: MatchRange | null;
  branch: MatchRange | null;
}

/** Null for blank text, which searches nothing. */
export function parsePrQuery(text: string): PrQuery | null {
  const needle = text.trim();
  if (!needle) return null;
  const digits = /^[#!]?(\d+)$/.exec(needle)?.[1] ?? null;
  const numbersOnly = digits !== null && digits !== needle;
  // A case-insensitive RegExp, not toLowerCase: lower-casing can change a string's length and shift the offsets.
  const pattern = numbersOnly ? null : new RegExp(needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "iu");
  return { digits, pattern };
}

function find(pattern: RegExp | null, value: string): MatchRange | null {
  const m = pattern?.exec(value);
  return m ? [m.index, m.index + m[0].length] : null;
}

/** Where `pr` matches the query, for the row to highlight; null when it does not match. */
export function matchPr(pr: PullRequest, { digits, pattern }: PrQuery): PrMatch | null {
  const number: MatchRange | null = digits !== null && String(pr.number).startsWith(digits) ? [0, digits.length] : null;
  const title = find(pattern, pr.title);
  const branch = find(pattern, pr.head);
  return number || title || branch ? { number, title, branch } : null;
}

/** Each PR is compared against its own viewer; an empty viewer (unknown) never matches. */
export const matchesPreset = (p: PullRequest, preset: PrFilterPreset): boolean =>
  preset === "mine"
    ? p.viewer !== "" && p.author === p.viewer
    : preset === "review"
      ? p.viewer !== "" && p.reviewers.includes(p.viewer)
      : true;

/** No PR has a known viewer: Mine / Review requested would match nothing and read as "none". */
export const hasNoViewer = (all: PullRequest[]): boolean => all.length > 0 && all.every((p) => p.viewer === "");

/** The open PRs a filter and a search text show. `all` is newest update first, and that order is kept. */
export function searchPrs(all: PullRequest[], filter: PrFilter, text: string): PrSearchResult {
  const query = parsePrQuery(text);
  const matching = query ? all.filter((p) => matchPr(p, query)) : all;
  const narrowed = matching.filter(
    (p) => (!filter.repo || p.repo === filter.repo) && (!filter.author || p.author === filter.author),
  );
  const preset = hasNoViewer(all) ? "all" : filter.preset;
  const prs = narrowed.filter((p) => matchesPreset(p, preset));
  const isExact = (p: PullRequest) => String(p.number) === query?.digits;
  return {
    prs: [...prs.filter(isExact), ...prs.filter((p) => !isExact(p))],
    counts: {
      mine: narrowed.filter((p) => matchesPreset(p, "mine")).length,
      review: narrowed.filter((p) => matchesPreset(p, "review")).length,
      all: narrowed.length,
    },
    outside: query ? matching.length - prs.length : 0,
  };
}
