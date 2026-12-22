/**
 * The project whose Mockups tab a file belongs to: `<p>` for
 * `<p>/mockups/…` and `archived/<p>/mockups/…`, otherwise null — a file
 * outside a project's mockups folder has no Mockups route to link to.
 */
export const mockupProject = (filePath: string): string | null => {
  const parts = filePath.split("/");
  const rest = parts[0] === "archived" ? parts.slice(1) : parts;
  return rest.length >= 3 && rest[0] && rest[1] === "mockups" ? rest[0] : null;
};

/**
 * The markdown link Copy link puts on the clipboard: the workspace-relative
 * path as its text (what an agent reads) and the host-relative Mockups route
 * as its target (what a human clicks). Host-relative so it works on localhost,
 * over Tailscale and on a phone. `[`/`]` are escaped in the text and `(`/`)`
 * encoded in the target so a file name cannot end the link early. An archived
 * project's file links to the same tab, which opens it by its `?file=`.
 */
export const mockupLink = (relativePath: string, filePath: string, project: string) => {
  const text = relativePath.replace(/[\\[\]]/g, (c) => `\\${c}`);
  const file = encodeURIComponent(filePath).replace(/\(/g, "%28").replace(/\)/g, "%29");
  return `[${text}](/project/${encodeURIComponent(project)}/mockups?file=${file})`;
};
