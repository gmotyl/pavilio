/**
 * The pavilio-todo convention: every project's todos live in one Todoist project,
 * in a section named after the project's group (else the project), and carry a
 * `[project]` or `Project:` title prefix.
 */

export const TODO_PROJECT = "Pavilio";

/** The section new todos are written to: the group, else the project name. */
export function todoSection(project: string, group: string | null): string {
  return group ?? project;
}

/** The sections todos are read from: group first, then project, without duplicates. */
export function readSections(project: string, group: string | null): string[] {
  return group && group !== project ? [group, project] : [project];
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function prefixPattern(project: string): RegExp {
  const p = escapeRegExp(project);
  return new RegExp(`^\\s*(?:\\[${p}\\]|${p}:)`, "i");
}

/** True when the title starts with `[project]` or `project:` (case-insensitive). */
export function matchesPrefix(title: string, project: string): boolean {
  return prefixPattern(project).test(title);
}

/** The title without its project prefix, trimmed; unchanged (trimmed) when it has none. */
export function stripPrefix(title: string, project: string): string {
  return title.replace(prefixPattern(project), "").trim();
}

/** The Todoist web app link of a task. */
export function taskUrl(id: string): string {
  return `https://app.todoist.com/app/task/${encodeURIComponent(id)}`;
}

/**
 * The Todoist web app link for the write section. It opens the section's Todoist project:
 * `app/project/<id>` is a known-good link, while a direct section URL format is unverified.
 */
export function sectionUrl(projectId: string): string {
  return `https://app.todoist.com/app/project/${encodeURIComponent(projectId)}`;
}
