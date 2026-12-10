/** The `layout` preferences: one slice of the registry `declarations.ts` assembles. */

import { bool } from "./codecs";
import { definePreference } from "./types";

export const layoutPreferences = {
  /**
   * The focus layout: on `md` and up, the shell breadcrumb row and the project
   * title row are hidden. One switch for every tab and project — it replaced
   * the per-view wide/compact toggle (`view.wide`), whose stored values stay in
   * the workspace file, read by nothing.
   */
  focusLayout: definePreference({
    key: "layout.focus", // was: nothing — new with the focus layout
    scope: "global",
    default: false,
    codec: bool,
    portable: true,
  }),
};
