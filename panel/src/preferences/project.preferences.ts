/** The `project` preferences: one slice of the registry `declarations.ts` assembles. */

import { optionalStr } from "./codecs";
import { PROJECT_COLOR_HEX_RE, parseProjectMark } from "../features/projects/projectIdentity";
import { definePreference, type PreferenceCodec } from "./types";

export const projectPreferences = {
  /**
   * The project's colour as a hex string; "" = none stored, and readers fall
   * back to the colour derived from the name (nothing is written for it).
   * Scope argument: the project name.
   */
  projectColor: definePreference({
    key: "project.color", // was: <projectsDir>/.panel/project-colors.json (imported at boot)
    scope: "project",
    default: "",
    codec: {
      parse: (raw) => (PROJECT_COLOR_HEX_RE.test(raw) ? raw : ""),
      serialize: (value) => value,
      storesText: true,
    } satisfies PreferenceCodec<string>,
    portable: true,
  }),
  /**
   * The project's mark: "" | "lucide:<registered icon>" | "emoji:<one emoji>".
   * Anything else reads as "". Scope argument: the project name.
   */
  projectMark: definePreference({
    key: "project.mark", // was: nothing — new with project identity
    scope: "project",
    default: "",
    codec: {
      parse: (raw) => parseProjectMark(raw),
      serialize: (value) => value,
      storesText: true,
    } satisfies PreferenceCodec<string>,
    portable: true,
  }),
  /**
   * A project's own agent CLI, by launcher NAME, for the same reason as
   * `plansRunLauncher`. `null` (stored blank) is "no pick": the project
   * follows `plansRunLauncher`, then the first launcher with a ready run loop.
   * A pick that names a launcher no longer offered falls through the same way.
   */
  projectRunLauncher: definePreference<string | null>({
    key: "project.runLauncher", // was: nothing — new with the per-project agent CLI
    scope: "project",
    default: null,
    codec: optionalStr,
    portable: true,
  }),
};
