import { encodePathSegments } from "../../../src/features/markdown/viewRoute";

/** `<project>/wiki/…`: a wiki page, which opens in its project's wiki tab. */
const WIKI_PAGE = /^([^/]+)\/wiki\//;

/**
 * The panel route for a projectsDir-relative path: a wiki page opens in its project's wiki tab
 * (`/project/<p>/wiki?file=…`), so the wiki tree stays beside it; any other file in the bare
 * viewer (`/view/<path>`, each segment percent-encoded so `#`, `?` and spaces stay in the path).
 * Always a root-relative path with no host or port. The markdown renderer's wikilinks use this
 * function; links an agent prints come from `projectFileLink`, which differs only for files in
 * `FILE_SECTIONS`.
 */
export function panelLink(projectsRelPath: string): string {
  const project = WIKI_PAGE.exec(projectsRelPath)?.[1];
  return project
    ? `/project/${encodeURIComponent(project)}/wiki?file=${encodeURIComponent(projectsRelPath)}`
    : `/view/${encodePathSegments(projectsRelPath)}`;
}

/**
 * Sections whose project tab opens a projectsDir-relative `?file=` (`useFileViewer` owns the
 * param). A test holds each entry to be a project tab outside `SPECIAL_SECTIONS`.
 */
export const FILE_SECTIONS: ReadonlySet<string> = new Set(["notes", "memo", "progress", "qa", "mockups"]);

/** `encodeURIComponent` plus parentheses, which would end a Markdown link target early. */
const encodeParam = (value: string) =>
  encodeURIComponent(value).replace(/\(/g, "%28").replace(/\)/g, "%29");

/**
 * The panel link an agent prints for a projectsDir-relative path: a file in one of the
 * `FILE_SECTIONS`, live or under `archived/<p>/`, opens in its project's tab
 * (`/project/<p>/<section>?file=…`); everything else is `panelLink(path)` unchanged.
 */
export function projectFileLink(projectsRelPath: string): string {
  const parts = projectsRelPath.split("/");
  const [project, section, ...file] = parts[0] === "archived" ? parts.slice(1) : parts;
  return project && FILE_SECTIONS.has(section) && file.some(Boolean)
    ? `/project/${encodeParam(project)}/${section}?file=${encodeParam(projectsRelPath)}`
    : panelLink(projectsRelPath);
}
