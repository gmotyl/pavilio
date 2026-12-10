/** The `fileViewer` preferences: one slice of the registry `declarations.ts` assembles. */

import { oneOf } from "./codecs";
import { definePreference } from "./types";

export const fileViewerPreferences = {
  /** Split vs unified is a reading habit, not a property of the file. */
  fileViewerDiffLayout: definePreference<"split" | "unified">({
    key: "fileViewer.diffLayout", // was: nothing — new with the file viewer
    scope: "global",
    default: "split",
    codec: oneOf(["split", "unified"] as const),
    portable: true,
  }),
};
