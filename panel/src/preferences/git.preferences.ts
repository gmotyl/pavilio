/** The `git` preferences: one slice of the registry `declarations.ts` assembles. */

import { oneOf } from "./codecs";
import { definePreference } from "./types";

import type { GitViewMode } from "../features/git/useGitViewMode";

export const gitPreferences = {
  gitViewMode: definePreference<GitViewMode>({
    key: "git.viewMode", // was: panel-git-view-mode
    scope: "global",
    default: "flat",
    codec: oneOf<GitViewMode>(["flat", "tree"]),
    portable: true,
  }),
};
