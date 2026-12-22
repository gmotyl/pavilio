/**
 * Sections with bespoke rendering that bypass the generic file-list / inline
 * FileViewer path (repos, iterm, context, todo have their own surfaces; plans and
 * wiki use their own trees — PlansTab / WikiTab — which manage the `?file=`
 * param themselves).
 */
export const SPECIAL_SECTIONS = new Set(["repos", "iterm", "context", "todo", "plans", "wiki"]);

/**
 * The project tabs every project starts from, in order. `useProjectTabs` adds `wiki` and
 * `repos` when present. Kept here, free of React, so server code and node tests can read it.
 */
export const PROJECT_SECTIONS = [
  "iterm",
  "plans",
  "todo",
  "context",
  "notes",
  "memo",
  "progress",
  "mockups",
  "qa",
];
