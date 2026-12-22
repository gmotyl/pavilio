/**
 * Wikilinks (D14) for the markdown renderer: `[[<path from project root>]]`, optional
 * `<project>:` prefix, optional `|label`. Parsing is the server's pure module, shared as is.
 */
import { parseWikiLink, type WikiLink } from "../../../server/lib/wiki/wikilinks";
import { panelLink } from "../../../server/lib/wiki/panel-link";

/** Attribute the plugin puts on every wikilink anchor: the target's projectsDir-relative path. */
export const WIKILINK_ATTR = "data-wikilink";
export const WIKILINK_MISSING_CLASS = "wikilink-missing";

/**
 * The project a file under projectsDir belongs to: the first segment of its path. Virtual
 * prefixes (`_root/…`, `_skills/…`, `_help/…`) are not projects, so they own no wikilinks.
 */
export function owningProject(basePath: string | undefined): string | undefined {
  const first = basePath?.split("/")[0];
  return first && !first.startsWith("_") ? first : undefined;
}

/** The projectsDir-relative `.md` path a link points at, or null when no project is known. */
export function wikiLinkPath(link: WikiLink, fromProject: string | undefined): string | null {
  const project = link.project ?? fromProject;
  return project ? `${project}/${link.target}.md` : null;
}

type MdNode = {
  type: string;
  value?: string;
  url?: string;
  children?: MdNode[];
  data?: Record<string, unknown>;
};

/**
 * Where a wikilink target opens: a wiki page in its project's wiki tab (`?file=`), any other file
 * in the bare viewer. For the same projectsDir-relative path, `scripts/wiki panel-link`
 * (`projectFileLink`) prints the same links except for files in `FILE_SECTIONS`, which it opens in
 * their project tab.
 */
const linkHref = panelLink;

const LINK = /\[\[([^[\]\n]+)\]\]/g;

/** Nodes whose text must not become links: code is verbatim, and links cannot nest. */
const SKIP = new Set(["code", "inlineCode", "html", "link", "linkReference", "definition"]);

function splitText(
  value: string,
  fromProject: string | undefined,
  generated: Set<string> | undefined,
): MdNode[] | null {
  const out: MdNode[] = [];
  let last = 0;
  for (const match of value.matchAll(LINK)) {
    const link = parseWikiLink(match[1]);
    if (!link) continue;
    const at = match.index ?? 0;
    if (at > last) out.push({ type: "text", value: value.slice(last, at) });
    const path = wikiLinkPath(link, fromProject);
    if (path) generated?.add(path);
    const text: MdNode = { type: "text", value: link.label };
    out.push(
      path
        ? {
            type: "link",
            url: linkHref(path),
            children: [text],
            data: { hProperties: { [WIKILINK_ATTR]: path } },
          }
        : // No owning project to resolve against: unresolved, so warning text.
          {
            type: "emphasis",
            children: [text],
            data: { hName: "span", hProperties: { className: [WIKILINK_MISSING_CLASS] } },
          },
    );
    last = at + match[0].length;
  }
  if (last === 0) return null;
  if (last < value.length) out.push({ type: "text", value: value.slice(last) });
  return out;
}

function transform(
  node: MdNode,
  fromProject: string | undefined,
  generated: Set<string> | undefined,
): void {
  if (!node.children) return;
  const next: MdNode[] = [];
  for (const child of node.children) {
    if (child.type === "text" && child.value) {
      const parts = splitText(child.value, fromProject, generated);
      if (parts) {
        next.push(...parts);
        continue;
      }
    } else if (!SKIP.has(child.type)) {
      transform(child, fromProject, generated);
    }
    next.push(child);
  }
  node.children = next;
}

/**
 * Remark plugin: rewrites `[[…]]` in mdast `text` nodes into links to the viewer route
 * (`/view/<project>/<path>.md`), or to the wiki tab for wiki pages. Code nodes carry `value`,
 * not text children, so fences and inline code stay verbatim.
 *
 * `generated`, when given, receives the path of every link the plugin itself created. It is the
 * only trustworthy list of wikilinks in a render: raw HTML can author a `data-wikilink`
 * attribute, and a raw-source scan also sees `[[…]]` inside comments, HTML and link text.
 */
export default function remarkWikiLinks(
  options: { basePath?: string; generated?: Set<string> } = {},
) {
  const fromProject = owningProject(options.basePath);
  return (tree: MdNode) => transform(tree, fromProject, options.generated);
}
