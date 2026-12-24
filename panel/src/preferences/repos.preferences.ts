/** The `repos` preferences: one slice of the registry `declarations.ts` assembles. */

import { isRecord, num, oneOf } from "./codecs";
import { definePreference, type PreferenceCodec } from "./types";

/** The language a PR story is written in; English unless the user picks Polish. */
export type StoryLanguage = "en" | "pl";

/** Which view the project's Repos tab opens on. */
export type ReposView = "review" | "code" | "prs";
export const REPOS_VIEWS: readonly ReposView[] = ["review", "code", "prs"];

/** The PRs view's filter: a preset chip plus an optional author and repo narrowing it. */
export type PrFilterPreset = "mine" | "review" | "all";
export interface PrFilter {
  preset: PrFilterPreset;
  author: string | null;
  /** A linked repository's `repos.json` name. */
  repo: string | null;
}
const PR_FILTER_PRESETS: readonly string[] = ["mine", "review", "all"];

/** Whole-value: an unknown preset or a non-string author or repo reads as the default. */
const prFilterCodec: PreferenceCodec<PrFilter> = {
  parse(raw) {
    const parsed = JSON.parse(raw) as unknown;
    if (!isRecord(parsed)) throw new Error(`not a PR filter: ${raw}`);
    // Filters stored before the repo select existed have no `repo`.
    const { preset, author, repo = null } = parsed;
    if (
      typeof preset !== "string" ||
      !PR_FILTER_PRESETS.includes(preset) ||
      !(author === null || typeof author === "string") ||
      !(repo === null || typeof repo === "string")
    ) {
      throw new Error(`not a PR filter: ${raw}`);
    }
    return { preset: preset as PrFilterPreset, author, repo };
  },
  serialize: (value) => JSON.stringify(value),
};

export const reposPreferences = {
  /**
   * The width of every repo file tree — the changed-path list the git views
   * render beside a diff. One of those trees did store a width before: the
   * history tree, under the git-history-only `git.history.paneWidth`. The two
   * working-tree trees stored nothing, because their pane was the hardcoded
   * `w-[240px]`. The default is 280 — the history tree's own — so the only
   * width anyone could have dragged carries over by value, and a workspace
   * with no entry opens at the number the history tree always opened at.
   *
   * One key for all of them, not one per view: the trees are the same tree in
   * several places, and a width dragged in one is the width you want in the
   * next. `git.history.paneWidth` is retired with no migration, per the
   * registry's standing policy — a dragged handle simply opens at 280 once.
   * Its orphan is not the usual quiet one, though: the key was `portable`, so
   * it sits as a line in the workspace's `.pavilio/preferences/<machineId>.json`
   * rather than only in a browser, and hand-seeding this key means deleting that
   * line.
   *
   * Global, not `repo`, even though a tree only ever appears beside a repo's
   * diff. How wide you like to read a list of changed paths is a habit; it
   * does not become a different preference because you switched repository.
   * The scope is also load-bearing for the key: a `repo` scope would append
   * `@<repo>` to the storage key, and this one is read under the bare key.
   */
  repoTreePaneWidth: definePreference({
    key: "repos.tree.paneWidth", // was: git.history.paneWidth (history tree only; the working-tree trees had a fixed width)
    scope: "global",
    default: 280,
    codec: num,
    portable: true,
  }),
  /** Per project: one project is mostly reviewed, another mostly coded in. */
  reposView: definePreference<ReposView>({
    key: "repos.view", // was: nothing — new with the Repos tab views
    scope: "project",
    default: "code",
    codec: oneOf(REPOS_VIEWS),
    portable: true,
  }),
  reposPrFilter: definePreference<PrFilter>({
    key: "repos.prFilter", // was: nothing — new with the PRs view
    scope: "project",
    default: { preset: "review", author: null, repo: null },
    codec: prFilterCodec,
    portable: true,
  }),
  /**
   * The workspace default answer language: what every project without its
   * own `projectLanguage` answers in (todo prompts, PR stories, the terminal
   * start pill). The key keeps its old name, so nothing migrates.
   */
  storyLanguage: definePreference<StoryLanguage>({
    key: "repos.storyLanguage", // was: nothing — new with story languages
    scope: "global",
    default: "en",
    codec: oneOf<StoryLanguage>(["en", "pl"]),
    portable: true,
  }),
};
