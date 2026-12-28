import { describe, expect, it } from "vitest";

import { preferences } from "../declarations";
import { __resetPreferenceStoreForTests, readPreference, writePreference } from "../store";

const globals = globalThis as unknown as { __PAVILIO_PREFS__?: Record<string, unknown> };

const AUTOPLAY_KEY = "speech.autoplayPart";
const ARM_PRELOAD_KEY = "speech.armPreloadPart";

/** A page load handed `stored` as its preferences document. */
function loadPage(stored: Record<string, unknown>): void {
  __resetPreferenceStoreForTests();
  globals.__PAVILIO_PREFS__ = { version: 1, ...stored };
}

describe("speech part preferences", () => {
  it("autoplay part defaults to the 80/20 section", () => {
    loadPage({});
    expect(readPreference(preferences.speechAutoplayPart)).toBe("section");
  });

  it("arm preload part defaults to the whole answer", () => {
    loadPage({});
    expect(readPreference(preferences.speechArmPreloadPart)).toBe("whole");
  });

  it("a malformed part reads as the default", () => {
    for (const stored of ["summary", "Body", "", 20, true, null, { part: "body" }]) {
      loadPage({ [AUTOPLAY_KEY]: stored, [ARM_PRELOAD_KEY]: stored });
      const shown = JSON.stringify(stored);
      expect(readPreference(preferences.speechAutoplayPart), shown).toBe("section");
      expect(readPreference(preferences.speechArmPreloadPart), shown).toBe("whole");
    }
    // Each of the three is a value, not a fallback.
    for (const stored of ["body", "section", "whole"]) {
      loadPage({ [AUTOPLAY_KEY]: stored, [ARM_PRELOAD_KEY]: stored });
      expect(readPreference(preferences.speechAutoplayPart)).toBe(stored);
      expect(readPreference(preferences.speechArmPreloadPart)).toBe(stored);
    }
  });

  it("both part preferences are portable", () => {
    loadPage({});
    expect(preferences.speechAutoplayPart).toMatchObject({ key: AUTOPLAY_KEY, portable: true });
    expect(preferences.speechArmPreloadPart).toMatchObject({
      key: ARM_PRELOAD_KEY,
      portable: true,
    });

    writePreference(preferences.speechAutoplayPart, "body");
    writePreference(preferences.speechArmPreloadPart, "section");
    expect(globals.__PAVILIO_PREFS__).toMatchObject({
      [AUTOPLAY_KEY]: "body",
      [ARM_PRELOAD_KEY]: "section",
    });
    expect(localStorage.length).toBe(0);
  });
});
