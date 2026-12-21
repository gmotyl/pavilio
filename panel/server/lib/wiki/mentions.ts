import { readFileSync } from "fs";
import { join } from "path";

import { sourceKind, walkWikiPages, type WikiPage } from "./pages";
import { extractWikiLinks } from "./wikilinks";

/**
 * Slugs are namespaced by the knowledge page they would become, as a wiki-relative path without
 * `.md`: `entities/<slug>` (from frontmatter `entities:`) and `concepts/<slug>` (from
 * `concepts:`). A page writer for slug `concepts/x` writes `wiki/concepts/x.md`, so an entity and a
 * concept sharing a bare name never collide. Frontmatter lists carry bare names; a name that
 * already carries its own namespace prefix (`concepts/x`) or is written as a wikilink
 * (`[[wiki/concepts/x]]`, `[[x]]`) is normalised to the same slug.
 */
export type MentionsResult = {
  slugs: Record<string, string[]>; // slug → sorted wiki-relative paths of the source-like pages naming it
  qualifying: string[]; // sorted slugs whose knowledge page should be written now
};

export type MentionsOptions = {
  touched?: string[]; // namespaced slugs this run touched; narrows `qualifying`
  pages?: WikiPage[]; // the project's `walkWikiPages` result, to skip walking again
};

/** Mentions needed before a slug earns a knowledge page, unless it is a glossary term. */
export const MENTION_THRESHOLD = 2;

/**
 * Source kinds trusted on a single mention: the user's own records and supplied material. One such
 * source page qualifies a slug; every other kind (progress, article, youtube, …) still needs
 * `MENTION_THRESHOLD`.
 */
export const HIGH_TRUST_KINDS = ["note", "memo", "adr", "file", "snippet"] as const;

/**
 * Whether a source page is high-trust. Kind as the wiki tree buckets it (`sourceKind`): the subdir
 * of `sources/<kind>/…`, else the stem prefix of `sources/<kind>-<stem>.md`; accepts project-root
 * (`wiki/sources/…`) and wiki-relative (`sources/…`) paths. Pages outside `sources/` (repo
 * subtrees, notes, questions) and generated `index.md` pages are never high-trust.
 */
export function isHighTrust(sourcePath: string): boolean {
  if (sourcePath === "index.md" || sourcePath.endsWith("/index.md")) return false;
  const kind = sourceKind(sourcePath.replace(/^wiki\//, ""));
  return kind !== null && (HIGH_TRUST_KINDS as readonly string[]).includes(kind);
}

const NAMESPACES = ["entities", "concepts"] as const;

/** Source-like pages: `sources/**` and anything inside a repo subtree `repos/<repo>/**`. */
function isSourceLike(path: string): boolean {
  return path.startsWith("sources/") || /^repos\/[^/]+\/.+/.test(path);
}

/**
 * The namespaced slug a frontmatter item under `ns` names. Accepts a bare name (`x`), a namespaced
 * one (`concepts/x`) and a wikilink (`[[x]]`, `[[wiki/concepts/x|Label]]`); an explicit namespace
 * in the item wins over the field it sits in. Empty → null.
 */
function itemSlug(ns: (typeof NAMESPACES)[number], raw: string): string | null {
  let name = raw.trim();
  const link = /^\[\[(.*)\]\]$/.exec(name);
  if (link) name = link[1].split("|")[0].split("#")[0].trim();
  name = name.replace(/\.md$/i, "").replace(/^wiki\//, "");
  const explicit = NAMESPACES.find((n) => name.startsWith(`${n}/`));
  if (explicit) return name.length > explicit.length + 1 ? name : null;
  return name ? `${ns}/${name}` : null;
}

function pageSlugs(page: WikiPage): Set<string> {
  const slugs = new Set<string>();
  for (const ns of NAMESPACES) {
    for (const raw of page.frontmatter[ns] ?? []) {
      const slug = itemSlug(ns, raw);
      if (slug) slugs.add(slug);
    }
  }
  return slugs;
}

/**
 * Concept slugs the glossary points at (`See [[wiki/concepts/<slug>]]`). A missing CONTEXT.md is
 * an empty glossary; links into another project's wiki are ignored.
 */
export function glossarySlugs(contextMarkdown: string): Set<string> {
  const slugs = new Set<string>();
  for (const link of extractWikiLinks(contextMarkdown)) {
    if (link.project) continue;
    if (/^wiki\/concepts\/.+/.test(link.target)) slugs.add(link.target.slice("wiki/".length));
  }
  return slugs;
}

function readGlossary(contextPath: string): Set<string> {
  try {
    return glossarySlugs(readFileSync(contextPath, "utf8"));
  } catch {
    return new Set();
  }
}

const byCodeUnit = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Count which source-like pages of `<projectDir>/wiki` name each slug. A slug qualifies at
 * `MENTION_THRESHOLD` distinct pages, or at one when that page is high-trust (`isHighTrust`) or
 * `<projectDir>/CONTEXT.md` lists the slug as a glossary term. `questions/` and `notes/` (and every
 * other non-source page) never count.
 */
export function countMentions(projectDir: string, options: MentionsOptions = {}): MentionsResult {
  const sets = new Map<string, Set<string>>();
  for (const page of options.pages ?? walkWikiPages(join(projectDir, "wiki"))) {
    if (!isSourceLike(page.path)) continue;
    for (const slug of pageSlugs(page)) {
      let set = sets.get(slug);
      if (!set) sets.set(slug, (set = new Set()));
      set.add(page.path);
    }
  }

  const glossary = readGlossary(join(projectDir, "CONTEXT.md"));
  const touched = options.touched ? new Set(options.touched) : null;
  const slugs: Record<string, string[]> = {};
  const qualifying: string[] = [];
  for (const slug of [...sets.keys()].sort(byCodeUnit)) {
    const pages = [...sets.get(slug)!].sort(byCodeUnit);
    slugs[slug] = pages;
    const enough =
      pages.length >= MENTION_THRESHOLD
      || (pages.length >= 1 && (glossary.has(slug) || pages.some(isHighTrust)));
    if (enough && (!touched || touched.has(slug))) qualifying.push(slug);
  }
  return { slugs, qualifying };
}
