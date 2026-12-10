/** The `notifications` preferences: one slice of the registry `declarations.ts` assembles. */

import { bool } from "./codecs";
import { definePreference } from "./types";

export const notificationsPreferences = {
  /**
   * Whether this device raises a system notification when a hidden cell needs
   * attention. OFF by default: the switch is only useful once the browser has
   * granted permission, and that prompt is the user's to raise.
   *
   * NOT portable: the permission it pairs with is per device. Carried to a
   * machine that never granted it, an "on" would be a switch that does
   * nothing — or one that prompts on a device the user never chose.
   */
  notificationsOn: definePreference({
    key: "notifications.on", // was: nothing — notifications are new
    scope: "global",
    default: false,
    codec: bool,
    portable: false,
  }),
};
