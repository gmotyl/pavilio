import {
  readLastReposQuery,
  readLastSectionFile,
} from "../shell/lastPath";

export interface ProjectTab {
  label: string;
  to: string;
  active: boolean;
  state?: { explicit: true };
  /** A count shown after the label (the Todo tab's todo count). */
  count?: number;
}

interface Options {
  projectName: string | undefined;
  section: string | undefined;
  hasRepos: boolean;
  /** The project has `wiki/` — adds the `wiki` tab right after `context`. */
  hasWiki?: boolean;
  /**
   * The project lives under `archived/`: the read-only view hides `iterm`,
   * `todo` and `repos` outright (hidden, not disabled — dead tabs only confuse).
   */
  archived?: boolean;
  /**
   * The project is in the live project list. Only a listed project gets a Todo page, so a
   * session-only or otherwise unlisted name gets no Todo tab. Defaults to listed.
   */
  listed?: boolean;
  /** The Todo tab's count, from the last loaded list (`useTodoCount`); none before it loaded. */
  todoCount?: number;
}

/** The repos tab reads "Code"; its route segment stays `repos`. */
export const REPOS_LABEL = "Code";

/** The todo tab reads "Todo"; its route segment stays `todo`. */
export const TODO_LABEL = "Todo";

const SECTIONS = [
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

export function useProjectTabs({
  projectName,
  section,
  hasRepos,
  hasWiki = false,
  archived = false,
  listed = true,
  todoCount,
}: Options): { tabs: ProjectTab[]; activeTab: ProjectTab } {
  const sections = archived || !listed ? SECTIONS.filter((s) => s !== "todo") : [...SECTIONS];
  if (hasWiki) sections.splice(sections.indexOf("context") + 1, 0, "wiki");
  // Code (the repos route) sits just before QA, which is always the last tab.
  if (hasRepos && !archived) sections.splice(sections.indexOf("qa"), 0, "repos");
  const nonIterm = sections.filter((s) => s !== "iterm");
  const name = projectName ?? "";

  const tabs: ProjectTab[] = [
    ...(archived
      ? []
      : [
          {
            label: "iterm",
            to: `/project/${name}/iterm`,
            active: section === "iterm",
          },
        ]),
    {
      label: "Overview",
      to: `/project/${name}`,
      active: !section,
      state: { explicit: true },
    },
    ...nonIterm.map<ProjectTab>((s) => {
      const base = `/project/${name}/${s}`;
      if (s === "repos") {
        const storedQuery = readLastReposQuery(name);
        return {
          label: REPOS_LABEL,
          to: storedQuery ? `${base}?${storedQuery}` : base,
          active: section === s,
        };
      }
      if (s === "todo") {
        // The todo list is live Todoist data — no `?file=` memory.
        return {
          label: TODO_LABEL,
          to: base,
          active: section === s,
          ...(todoCount !== undefined ? { count: todoCount } : {}),
        };
      }
      if (s === "context") {
        // Context tab has its own internal selection — no `?file=` memory.
        return { label: s, to: base, active: section === s };
      }
      const storedFile = readLastSectionFile(name, s);
      return {
        label: s,
        to: storedFile
          ? `${base}?file=${encodeURIComponent(storedFile)}`
          : base,
        active: section === s,
      };
    }),
  ];

  return { tabs, activeTab: tabs.find((t) => t.active) || tabs[0] };
}
