/** The `project` preferences: one slice of the registry `declarations.ts` assembles. */

import { oneOf, optionalStr } from "./codecs";
import { PROJECT_COLOR_HEX_RE, parseProjectMark } from "../features/projects/projectIdentity";
import type { StoryLanguage } from "./repos.preferences";
import { definePreference, type PreferenceCodec } from "./types";

const storyLanguageCodec = oneOf<StoryLanguage>(["en", "pl"]);

/**
 * An optional answer language: blank is "no pick" (`null`), and an unknown
 * stored value also reads as `null`, so the workspace default applies.
 */
const optionalLanguage: PreferenceCodec<StoryLanguage | null> = {
  parse(raw) {
    if (raw === "") return null;
    try {
      return storyLanguageCodec.parse(raw);
    } catch {
      return null;
    }
  },
  serialize: (value) => value ?? "",
  storesText: true,
};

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
  /**
   * The project's own answer language. `null` (stored blank) is "no pick": the
   * project follows the workspace default (`storyLanguage`). Scope argument:
   * the project name.
   */
  projectLanguage: definePreference<StoryLanguage | null>({
    key: "project.language", // was: nothing — new with the per-project answer language
    scope: "project",
    default: null,
    codec: optionalLanguage,
    portable: true,
  }),
};
