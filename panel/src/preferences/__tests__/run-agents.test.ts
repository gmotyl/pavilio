import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { preferences } from "../declarations";
import { RUN_BUTTONS } from "../project.preferences";
import { __resetPreferenceStoreForTests, readPreference } from "../store";

type PrefGlobals = { __PAVILIO_PREFS__?: Record<string, unknown> };
const globals = globalThis as unknown as PrefGlobals;

/** What `project.runAgents` reads as when the workspace file holds `stored` for the project. */
function readAgents(stored: unknown) {
  globals.__PAVILIO_PREFS__ = { version: 1, "project.runAgents@acme": stored };
  __resetPreferenceStoreForTests();
  return readPreference(preferences.projectRunAgents, "acme");
}

/** The same for `project.defaultAgent`. */
function readDefault(stored: unknown) {
  globals.__PAVILIO_PREFS__ = { version: 1, "project.defaultAgent@acme": stored };
  __resetPreferenceStoreForTests();
  return readPreference(preferences.projectDefaultAgent, "acme");
}

const GRILL = { cli: "claude", model: "opus", effort: "high" };

describe("run agent preferences", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 200 })));
  });

  afterEach(() => {
    delete globals.__PAVILIO_PREFS__;
    __resetPreferenceStoreForTests();
    vi.unstubAllGlobals();
  });

  it("keeps an override for every run button", () => {
    const all = Object.fromEntries(RUN_BUTTONS.map((id) => [id, GRILL]));
    expect(RUN_BUTTONS).toHaveLength(7);
    expect(readAgents(all)).toEqual(all);
  });

  it("a bad override is dropped alone", () => {
    expect(
      readAgents({
        "todo.grill": GRILL,
        "todo.unknown": GRILL,
        "todo.run": { model: "opus" },
        "todo.goal": { cli: " " },
        "todo.ask": null,
        "plan.run": "claude",
        "plan.archive": { cli: 5 },
        "pr.explain": { cli: "opencode" },
      }),
    ).toEqual({ "todo.grill": GRILL, "pr.explain": { cli: "opencode" } });
  });

  it("a __proto__ or constructor key does not get through", () => {
    // Parsed from text: in an object literal `__proto__` would set the prototype instead.
    const agents = readAgents(
      JSON.parse('{"__proto__":{"cli":"evil","todo.run":{"cli":"evil"}},"constructor":{"cli":"evil"},"todo.ask":{"cli":"codex"}}'),
    );
    expect(Object.keys(agents)).toEqual(["todo.ask"]);
    expect(Object.getPrototypeOf(agents)).toBe(Object.prototype);
    expect(agents["todo.run"]).toBeUndefined();
  });

  it("a blank field is dropped alone", () => {
    const agents = readAgents({
      "todo.run": { cli: "claude", model: "  ", effort: "high" },
      "todo.ask": { cli: "codex", model: "gpt-6.1-sol", effort: 3 },
    });
    // Strict: a dropped field is absent, not present as `undefined`.
    expect(agents).toStrictEqual({
      "todo.run": { cli: "claude", effort: "high" },
      "todo.ask": { cli: "codex", model: "gpt-6.1-sol" },
    });
    expect(readDefault({ cli: "claude", model: "", effort: null, extra: 1 })).toStrictEqual({
      cli: "claude",
    });
  });

  it("garbage reads as the default", () => {
    for (const garbage of ["{not json", "", "text", 5, true, [], [GRILL], null]) {
      expect(readAgents(garbage), JSON.stringify(garbage)).toEqual({});
      expect(readDefault(garbage), JSON.stringify(garbage)).toBeNull();
    }
    expect(readDefault({ model: "opus" })).toBeNull();
  });
});
