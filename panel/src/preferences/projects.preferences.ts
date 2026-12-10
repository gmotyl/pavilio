/** The `projects` preferences: one slice of the registry `declarations.ts` assembles. */

import { json } from "./codecs";
import { definePreference } from "./types";

export const projectsPreferences = {
  favoriteProjects: definePreference<string[]>({
    key: "projects.favorites", // was: panel:favoriteProjects
    scope: "global",
    default: [],
    codec: json<string[]>(),
    portable: true,
  }),
};
