import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { preferences } from "../../../preferences/declarations";
import {
  __resetPreferenceStoreForTests,
  readPreference,
  writePreference,
} from "../../../preferences/store";
import { readProjectLanguage, useProjectLanguage } from "../useProjectLanguage";

type PrefGlobals = { __PAVILIO_PREFS__?: Record<string, unknown> };
const globals = globalThis as unknown as PrefGlobals;

beforeEach(() => {
  globals.__PAVILIO_PREFS__ = { version: 1 };
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response('{"ok":true}', { status: 200 })),
  );
});

afterEach(() => {
  cleanup();
  delete globals.__PAVILIO_PREFS__;
  __resetPreferenceStoreForTests();
  vi.unstubAllGlobals();
});

describe("useProjectLanguage", () => {
  it("falls back to the workspace default when the project has no pick", () => {
    writePreference(preferences.storyLanguage, "pl");
    const { result } = renderHook(() => useProjectLanguage("alpha"));
    expect(result.current.lang).toBe("pl");
    expect(result.current.overridden).toBe(false);
  });

  it("a project pick overrides the default for that project only", () => {
    const { result } = renderHook(() => useProjectLanguage("alpha"));
    act(() => result.current.setLang("pl"));
    expect(result.current.lang).toBe("pl");
    expect(result.current.overridden).toBe(true);
    const other = renderHook(() => useProjectLanguage("beta"));
    expect(other.result.current.lang).toBe("en");
    expect(other.result.current.overridden).toBe(false);
    expect(readProjectLanguage("beta")).toBe("en");
  });

  it("picking the default value clears the override", () => {
    writePreference(preferences.projectLanguage, "pl", "alpha");
    const { result } = renderHook(() => useProjectLanguage("alpha"));
    expect(result.current.overridden).toBe(true);
    act(() => result.current.setLang("en"));
    expect(result.current.lang).toBe("en");
    expect(result.current.overridden).toBe(false);
    expect(readPreference(preferences.projectLanguage, "alpha")).toBeNull();
  });

  it("an unknown stored value reads as unset", () => {
    __resetPreferenceStoreForTests();
    globals.__PAVILIO_PREFS__ = { version: 1, "project.language@alpha": "de" };
    expect(readPreference(preferences.projectLanguage, "alpha")).toBeNull();
    const { result } = renderHook(() => useProjectLanguage("alpha"));
    expect(result.current.lang).toBe("en");
    expect(result.current.overridden).toBe(false);
  });

  it("readProjectLanguage without a project returns the workspace default", () => {
    writePreference(preferences.storyLanguage, "pl");
    expect(readProjectLanguage(undefined)).toBe("pl");
    expect(readProjectLanguage(null)).toBe("pl");
  });
});
