/** The `alerts` preferences: one slice of the registry `declarations.ts` assembles. */

import { clampedNum } from "./codecs";
import { definePreference } from "./types";

export const alertsPreferences = {
  /**
   * How long a transient alert stays up, in seconds — one value for every
   * kind (it replaces the old per-kind 4/4/6/8 s table). Persistent alerts
   * ignore it. The codec clamps on read, so a hand-edited workspace file with
   * 0 or 500 still yields 2 s or 60 s rather than an instant or endless alert.
   */
  alertsDurationSeconds: definePreference({
    key: "alerts.durationSeconds", // was: nothing — a hard-coded per-kind table
    scope: "global",
    default: 15,
    codec: clampedNum(2, 60),
    portable: true,
  }),
};
