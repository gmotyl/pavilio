import { describe, expect, it, vi } from "vitest";
import { listEngines, listVoices } from "anytts";

/**
 * anytts lists an engine the seam does not configure: the settings boundary
 * must treat it as unknown, or it would reach `resolveVoice` and throw.
 */
vi.mock("anytts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("anytts")>();
  return {
    ...actual,
    listEngines: () => [
      ...actual.listEngines(),
      { id: "unconfigured", label: "Unconfigured engine", runtimes: ["browser"] },
    ],
  };
});
import {
  DEFAULT_SPEECH_VOICE,
  getStoredEngine,
  getStoredVoices,
  setEngineVoice,
  setStoredEngine,
  voiceForProject,
} from "../voices";
import { preferences } from "../../../preferences/declarations";
import { storageKey } from "../../../preferences/types";

type PrefGlobals = { __PAVILIO_PREFS__?: Record<string, unknown> };
const globals = globalThis as unknown as PrefGlobals;

/** The picked voice is a PORTABLE preference: the document, never localStorage. */
const VOICE_KEY = storageKey(preferences.speechVoice);
const ENGINE_KEY = storageKey(preferences.speechEngine);

const voiceIds = (): string[] => listVoices("edge").map((voice) => voice.id);

/** The voice the current engine speaks with when no project overrides it. */
const effectiveVoice = (): string => voiceForProject(undefined);

describe("default voice", () => {
  it("defaults to Ryan when nothing is stored", () => {
    expect(DEFAULT_SPEECH_VOICE).toBe("en-GB-RyanNeural");
    // A voice of the default engine's catalog, so nothing falls back from it.
    expect(voiceIds()).toContain(DEFAULT_SPEECH_VOICE);
    expect(effectiveVoice()).toBe("en-GB-RyanNeural");

    setEngineVoice("edge", "en-US-EmmaMultilingualNeural");
    expect(effectiveVoice()).toBe("en-US-EmmaMultilingualNeural");
    expect(globals.__PAVILIO_PREFS__![VOICE_KEY]).toEqual({ edge: "en-US-EmmaMultilingualNeural" });
    expect(localStorage.length).toBe(0);
  });

  it("keeps any voice of the engine's catalog, single-language ones included", () => {
    // The multilingual-only invariant is gone: the catalog is anytts', and a
    // Polish voice is a voice of the edge engine like any other.
    expect(voiceIds()).toContain("pl-PL-MarekNeural");
    setEngineVoice("edge", "pl-PL-MarekNeural");
    expect(effectiveVoice()).toBe("pl-PL-MarekNeural");
  });

  it("a stale stored voice resolves to the engine default", () => {
    // The declaration's codec checks only the shape, so a dropped or hand-edited
    // id arrives intact (an old bare string reads as Edge's) and is resolved
    // through the seam's `resolveSpeechVoice` on read — and dropped from the
    // per-engine list Settings shows.
    globals.__PAVILIO_PREFS__![VOICE_KEY] = "xx-XX-NobodyNeural";
    expect(effectiveVoice()).toBe(DEFAULT_SPEECH_VOICE);
    expect(getStoredVoices()).toEqual({});

    globals.__PAVILIO_PREFS__![VOICE_KEY] = "";
    expect(effectiveVoice()).toBe(DEFAULT_SPEECH_VOICE);

    // An id outside the catalog is ignored by the setter.
    setEngineVoice("edge", "not-a-voice");
    expect(globals.__PAVILIO_PREFS__![VOICE_KEY]).toBe("");
    expect(effectiveVoice()).toBe(DEFAULT_SPEECH_VOICE);

    // The auth interlock stands in for the old "site data blocked" case: this
    // page received no document, so the read answers the default and the write
    // is dropped without throwing — the player keeps the stored default.
    delete globals.__PAVILIO_PREFS__;
    expect(effectiveVoice()).toBe(DEFAULT_SPEECH_VOICE);
    expect(() => setEngineVoice("edge", "en-US-EmmaMultilingualNeural")).not.toThrow();
    expect(effectiveVoice()).toBe(DEFAULT_SPEECH_VOICE);
  });
});

describe("getStoredEngine", () => {
  it("defaults to edge and keeps an engine anytts lists", () => {
    expect(getStoredEngine()).toBe("edge");
    expect(listEngines().map((engine) => engine.id)).toContain("edge");

    expect(setStoredEngine("edge")).toBe("edge");
    expect(globals.__PAVILIO_PREFS__![ENGINE_KEY]).toBe("edge");
    expect(getStoredEngine()).toBe("edge");
  });

  it("an engine anytts does not list reads as the default engine", () => {
    // A blank or stale engine reaching anytts would throw RangeError from
    // `resolveVoice` and from `synthesize`; the boundary answers the default.
    for (const stale of ["", "not-an-engine", "Edge"]) {
      globals.__PAVILIO_PREFS__![ENGINE_KEY] = stale;
      expect(getStoredEngine()).toBe("edge");
      globals.__PAVILIO_PREFS__![VOICE_KEY] = "xx-XX-NobodyNeural";
      expect(effectiveVoice()).toBe(DEFAULT_SPEECH_VOICE);
    }

    // The setter ignores an unknown engine rather than storing it.
    globals.__PAVILIO_PREFS__![ENGINE_KEY] = "edge";
    expect(setStoredEngine("not-an-engine")).toBe("edge");
    expect(globals.__PAVILIO_PREFS__![ENGINE_KEY]).toBe("edge");
  });

  it("an engine anytts lists but the seam does not configure reads as the default", () => {
    expect(listEngines().map((engine) => engine.id)).toContain("unconfigured");

    globals.__PAVILIO_PREFS__![ENGINE_KEY] = "unconfigured";
    expect(getStoredEngine()).toBe("edge");
    globals.__PAVILIO_PREFS__![VOICE_KEY] = "xx-XX-NobodyNeural";
    expect(() => effectiveVoice()).not.toThrow();
    expect(effectiveVoice()).toBe(DEFAULT_SPEECH_VOICE);

    globals.__PAVILIO_PREFS__![ENGINE_KEY] = "edge";
    expect(setStoredEngine("unconfigured")).toBe("edge");
    expect(globals.__PAVILIO_PREFS__![ENGINE_KEY]).toBe("edge");
  });
});
