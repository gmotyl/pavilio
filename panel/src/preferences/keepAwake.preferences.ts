/** The `keepAwake` preferences: one slice of the registry `declarations.ts` assembles. */

import { isRecord } from "./codecs";
import { definePreference, type PreferenceCodec } from "./types";

/** Holding off this PC's sleep while agents work, per machine. */
interface KeepAwakeSettings {
  enabled: boolean;
}

/** Not an object → throw (default); anything but `true` is off, as on the server. */
const keepAwakeCodec: PreferenceCodec<KeepAwakeSettings> = {
  parse(raw) {
    const parsed = JSON.parse(raw) as unknown;
    if (!isRecord(parsed)) throw new Error(`not keep-awake settings: ${raw}`);
    return { enabled: parsed.enabled === true };
  },
  serialize: (value) => JSON.stringify(value),
};

export const keepAwakePreferences = {
  /** The switch in Settings → Keep awake. The server reads the same key. */
  keepAwake: definePreference<KeepAwakeSettings>({
    key: "keepAwake", // was: nothing — new with the sleep hold
    scope: "global",
    default: { enabled: false },
    codec: keepAwakeCodec,
    portable: true,
  }),
};
