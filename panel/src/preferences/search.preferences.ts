/** The `search` preferences: one slice of the registry `declarations.ts` assembles. */

import { bool } from "./codecs";
import { definePreference } from "./types";

export const searchPreferences = {
  searchIncludeArchived: definePreference({
    key: "search.includeArchived", // was: panel-search-include-archived
    scope: "global",
    default: true,
    codec: bool,
    portable: true,
  }),
};
