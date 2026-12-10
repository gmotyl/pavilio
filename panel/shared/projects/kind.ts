/** Every value a project's `PROJECT.md` frontmatter `kind` may take. */
export const PROJECT_KINDS = ["project", "research", "knowledge"] as const;
export type ProjectKind = (typeof PROJECT_KINDS)[number];
