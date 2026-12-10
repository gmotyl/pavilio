/** The `research` preferences: one slice of the registry `declarations.ts` assembles. */

import { str } from "./codecs";
import { definePreference } from "./types";

export const researchPreferences = {
  /**
   * The directory under which `scripts/project spike-repo` creates each project's
   * spikes repo (research or ordinary). Kept as written (`~` unexpanded); a
   * blank value reads as the default. Portable: the CLI reads it off `.pavilio/preferences/<machineId>.json`.
   */
  researchSpikesRoot: definePreference({
    key: "research.spikesRoot", // was: nothing — new with spikes repos
    scope: "global",
    default: "~/git/prv/spikes",
    codec: str,
    portable: true,
  }),
};
