/** The `wiki` preferences: one slice of the registry `declarations.ts` assembles. */

import { bool, num, str } from "./codecs";
import { definePreference } from "./types";

export const wikiPreferences = {
  // Read by the server, not the panel UI: `server/lib/wiki/config.ts` takes
  // both defaults from here and `scripts/wiki config` prints them. Portable,
  // because that reader only ever sees the machine's `.pavilio/preferences/<machineId>.json`.
  /**
   * Whether session start catches the wiki up on records written since the
   * last ingest. `false` leaves ingest to note, session end and explicit runs
   * — the escape hatch design.md's Cost section names.
   */
  wikiSessionStartIngest: definePreference({
    key: "wiki.sessionStartIngest", // was: nothing — the wiki is new
    scope: "global",
    default: true,
    codec: bool,
    portable: true,
  }),
  /** The model every wiki writer subagent runs on. */
  wikiWriterModel: definePreference({
    key: "wiki.writerModel", // was: nothing — the wiki is new
    scope: "global",
    default: "haiku",
    codec: str,
    portable: true,
  }),
  /**
   * Page count above which the wiki's reading ladder may ask qmd first
   * (design.md D5). Below it the indexes are cheap enough on their own.
   */
  wikiSearchMinPages: definePreference({
    key: "wiki.searchMinPages", // was: nothing — new with qmd in the ladder
    scope: "global",
    default: 300,
    codec: num,
    portable: true,
  }),
};
