/** The `phonebox` preferences: one slice of the registry `declarations.ts` assembles. */

import { isRecord } from "./codecs";
import { definePreference, type PreferenceCodec } from "./types";

/**
 * The PhoneBox bridge, per machine. The webhook key is not here and must not be: this document is
 * committed to git (see server/lib/phonebox/phoneboxState.ts).
 */
export interface PhoneBoxSettings {
  enabled: boolean;
  /** Empty means the detected host. */
  host: string;
}

export const PHONEBOX_DEFAULTS: PhoneBoxSettings = { enabled: false, host: "" };

/** Bad fields fall back. The server reads the stored value through this as well. */
export function normalisePhoneBox(raw: unknown): PhoneBoxSettings {
  const r = isRecord(raw) ? raw : {};
  return {
    enabled: typeof r.enabled === "boolean" ? r.enabled : PHONEBOX_DEFAULTS.enabled,
    host: typeof r.host === "string" ? r.host.trim() : PHONEBOX_DEFAULTS.host,
  };
}

/** Not an object → throw (default); otherwise field-by-field normalised. */
const phoneBoxCodec: PreferenceCodec<PhoneBoxSettings> = {
  parse(raw) {
    const parsed = JSON.parse(raw) as unknown;
    if (!isRecord(parsed)) throw new Error(`not PhoneBox settings: ${raw}`);
    return normalisePhoneBox(parsed);
  },
  serialize: (value) => JSON.stringify(value),
};

export const phoneboxPreferences = {
  /** The PhoneBox bridge (Settings → PhoneBox). The server reads the same key. */
  phonebox: definePreference<PhoneBoxSettings>({
    key: "phonebox", // was: nothing — new with the PhoneBox bridge
    scope: "global",
    default: PHONEBOX_DEFAULTS,
    codec: phoneBoxCodec,
    portable: true,
  }),
};
