import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ALL_PREFERENCES } from "../declarations";
import { __resetPreferenceStoreForTests, readPreference, writePreference } from "../store";

/**
 * The registry invariant behind the store's value-shape bridge.
 *
 * The workspace file is hand-readable: a boolean is stored as `true` and a width
 * as `240`, not as `"true"` and `"240"` — while the codecs speak text, because
 * `localStorage` does. `toStored`/`toRaw` bridge the two, and that bridge is the
 * one place where a declaration's codec and its storage tier interact. A
 * declaration whose codec parses JSON but whose payload can be a bare string is
 * exactly where the bridge can lose data silently: the write succeeds, the read
 * answers the default, and nothing warns.
 *
 * So this asserts the property directly, for EVERY declaration, with values
 * chosen to be hostile to the bridge — strings that look like booleans, numbers
 * and JSON; empty strings; nulls; empty collections. A future declaration that
 * breaks the bridge fails here the moment it lands, rather than in a user's
 * file.
 *
 * `SAMPLES` is hand-written on purpose and the count is asserted: derived from
 * the registry it would iterate whatever exists, and a declaration added with no
 * samples would sail through testing nothing.
 */
const PROJECT = "alpha";
const REPO = "/root/git/prv/pavilio";

/** Representative — and deliberately awkward — values per declared key. */
const SAMPLES: Record<string, readonly unknown[]> = {
  // ── bool ────────────────────────────────────────────────────────────────
  "shell.leftSidebar.expanded": [true, false],
  "shell.rightSidebar.expanded": [true, false],
  "shell.rightSidebar.section.expanded": [true, false],
  "shell.project.expanded": [true, false],
  "shell.research.collapsed": [true, false],
  "layout.focus": [true, false],
  "fileList.sidebarCollapsed": [true, false],
  "wiki.sessionStartIngest": [true, false],
  "search.includeArchived": [true, false],
  "terminal.drawer.open": [true, false],
  "terminal.maximized": [true, false],
  "speech.answerPane.autoOpen": [true, false],
  "speech.pageCacheEnabled": [true, false],
  "time.form.resetAutoOnSave": [true, false],
  "plans.runBanner.expanded": [true, false],
  "notifications.on": [true, false],
  "preferences.readOnlyAlert.dismissed": [true, false],

  // ── num ─────────────────────────────────────────────────────────────────
  "terminal.drawer.width": [480, 0, 1, 1024, 23.5, -1],
  "fileList.paneWidth": [288, 0, 200, 560, 344.5, -1],
  "alerts.durationSeconds": [15, 2, 60, 30, 10.5],
  "repos.tree.paneWidth": [280, 0, 200, 480, 344.5, -1],
  "shell.leftSidebar.width": [240, 0, 180, 400, 344.5, -1],
  "shell.rightSidebar.width": [264, 0, 200, 440, 344.5, -1],
  "speech.answerComposer.height": [62, 0, 40, 320, 96.5, -1],
  "speech.answerPane.height": [4000, 0, 120, 720, 344.5, -1],
  // Bounded 0–100: only in-range values round-trip; the rest read as 100.
  "speech.answerPane.opacityBottom": [100, 0, 5, 40, 99.5],

  // ── str: the values that would round-trip WRONG through a JSON re-parse ──
  "speech.engine": ["edge", "", "true", "240", "null"],
  "speech.route": ["auto", "server", "", "true", "240", "null"],
  "speech.voice": [
    { edge: "fr-FR-VivienneMultilingualNeural" },
    {},
    { edge: "", elevenlabs: "true", azure: "240", cartesia: "null" },
  ],
  "plans.taskPrompt": ["Implement all tasks in {path}.", "", "true", "240", "null", "{}"],
  // `optionalStr`: text that may be absent. No "" sample — a blank stored
  // value reads back as `null` by design, since a blank override is none.
  "plans.taskPrompt.override": [null, "Only {change}.", "true", "240", "null", "{}"],
  // `optionalStr` again: a launcher name, or `null` for "nothing picked yet".
  "plans.runBanner.launcher": [null, "codex", "true", "240", "null", "{}"],
  // `optionalStr`: a project's own launcher name, or `null` for "no pick".
  "project.runLauncher": [null, "opencode", "true", "240", "null", "{}"],
  "project.language": [null, "en", "pl"],
  // A run agent, or `null` for "no pick"; awkward names stay names.
  "project.defaultAgent": [
    null,
    { cli: "claude", model: "opus", effort: "high" },
    { cli: "true", model: "240" },
    { cli: "null" },
  ],
  "project.runAgents": [
    {},
    { "todo.grill": { cli: "claude", model: "opus", effort: "high" } },
    { "todo.run": { cli: "240" }, "pr.explain": { cli: "null", model: "true" } },
  ],

  // ── oneOf ───────────────────────────────────────────────────────────────
  "repos.view": ["review", "code", "prs"],
  "fileViewer.diffLayout": ["split", "unified"],
  "repos.storyLanguage": ["en", "pl"],
  "git.viewMode": ["flat", "tree"],
  "todo.view": ["list", "columns"],
  "terminal.drawer.side": ["left", "right"],
  "speech.autoplayPart": ["body", "section", "whole"],
  "speech.armPreloadPart": ["body", "section", "whole"],

  // ── json, object- and array-valued ──────────────────────────────────────
  "fileList.sort": [
    { sortKey: "date", sortDir: "desc" },
    { sortKey: "name", sortDir: "asc" },
  ],
  "projects.favorites": [[], ["pavilio"], ["true", "240", ""]],
  "shell.sidebarOrder": [
    { top: [], groups: {} },
    { top: ["g:Fabrikam", "p:pavilio"], groups: { Fabrikam: ["anytts", "tailspin"] } },
  ],
  "shell.groupCollapsed": [{}, { Fabrikam: true, Other: false }],
  "repos.prFilter": [
    { preset: "review", author: null, repo: null },
    { preset: "mine", author: "gmotyl", repo: "shop-web" },
  ],
  "home.actions": [
    [],
    [{ label: "Go", runner: "shell", text: "ls", project: "pavilio" }],
    [{ label: "240", runner: "claude", text: "true", project: "null" }],
  ],
  "home.groupFilter": [null, "Fabrikam", "true", "240", "null", "{}"],
  "shell.starredOrder": [[], ["pavilio"], ["true", "240"]],
  "shell.starredCollapsed": [true, false],
  "shell.projectsCollapsed": [true, false],
  "time.report": [
    { period: "this-week", format: "text", detail: "detailed" },
    { period: "today", format: "markdown", detail: "summary" },
  ],
  "terminal.order": [[], ["sess-1"], ["true", "240"]],
  "terminal.minimised": [[], ["sess-1"], ["sess-1", "sess-2"], ["true", "240"]],
  "terminal.launchers": [
    [],
    [{ name: "claude", command: "claude" }],
    [
      { name: "resume", command: "codex resume --last" },
      { name: "240", command: "true" },
    ],
  ],
  "terminal.grid": [[], [{ id: "sess-1", x: 0, y: 0, w: 1, h: 1 }]],
  "composer.shortcuts": [
    [],
    [{ label: "Yes", text: "yes" }],
    [
      { label: "Go on", text: "continue" },
      { label: "240", text: "/pavilio-grill" },
    ],
  ],

  // ── project identity (validating text codecs) ───────────────────────────
  "project.color": ["", "#112233", "#abc"],

  // ── wiki ────────────────────────────────────────────────────────────────
  "wiki.writerModel": ["haiku", "sonnet", "claude-haiku-4-5", "true", "240"],
  "wiki.searchMinPages": [300, 1, 500, 10000],
  "research.spikesRoot": ["~/git/prv/spikes", "", "/srv/spikes", "true", "240"],
  // Already-normalised objects: the codec clamps, so only in-range values round-trip.
  activityLed: [
    { enabled: false, host: "192.168.10.156", port: 4210, colourAttention: "#00FF00", colourBusy: "#FF0000", brightness: 20, blinkMs: 150, pauseMs: 2000 },
    { enabled: true, host: "true", port: 1, colourAttention: "#abcdef", colourBusy: "#000000", brightness: 0, blinkMs: 1000, pauseMs: 10000 },
  ],
  keepAwake: [{ enabled: false }, { enabled: true }],
  phonebox: [
    { enabled: false, host: "" },
    { enabled: true, host: "192.0.2.7" },
    { enabled: true, host: "true" },
  ],
  "project.mark": ["", "lucide:rocket", "emoji:🚀", "emoji:🇵🇱"],

  // ── json whose payload can be a BARE STRING — the shape that breaks a
  //    bridge keyed off the declared default rather than off the codec ─────
  "terminal.focus": [null, "", "sess-1", "true", "240", "null"],
  "speech.armedCell": [null, "", "sess-1", "true", "240", "null"],
  "speech.modes": [null, {}, { "sess-1": "armed", "sess-2": "autoplay" }],
  "speech.voiceByProject": [
    {},
    { pavilio: { edge: "en-US-EmmaMultilingualNeural" } },
    { "240": { edge: "true" }, empty: {} },
  ],
  "speech.engineByProject": [{}, { pavilio: "pocket-pl" }, { "240": "true" }],
  "speech.rateByProject": [{}, { pavilio: 1.5 }, { "240": 2 }],
  "speech.cascadeOrder": [[], [{ id: "edge", on: false }], [{ id: "true", on: true }]],
  "speech.pronunciationByEngine": [{}, { edge: false, elevenlabs: true }],
  "nav.lastPath": [null, "", "/notes/today.md", "true", "240", "null"],
  "nav.lastFile": [null, "", "/notes/today.md", "true", "240", "null"],
  "nav.lastReposQuery": [null, "", "pavilio", "true", "240", "null"],
};

/** How many declarations the samples above are known to cover. */
const DECLARATION_COUNT = 79;

type PrefGlobals = { __PAVILIO_PREFS__?: Record<string, unknown> };
const globals = globalThis as unknown as PrefGlobals;

function scopeArgFor(scope: "global" | "project" | "repo"): string | undefined {
  if (scope === "global") return undefined;
  return scope === "repo" ? REPO : PROJECT;
}

beforeEach(() => {
  globals.__PAVILIO_PREFS__ = { version: 1 };
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response('{"ok":true}', { status: 200 })),
  );
});

afterEach(() => {
  delete globals.__PAVILIO_PREFS__;
  localStorage.clear();
  sessionStorage.clear();
  __resetPreferenceStoreForTests();
  vi.unstubAllGlobals();
});

describe("every declaration round-trips through the store", () => {
  it("the sample table covers the whole registry, and nothing else", () => {
    // Without this the loop below can pass by iterating nothing — the exact
    // failure mode of a test derived from the thing it is meant to pin.
    expect(ALL_PREFERENCES).toHaveLength(DECLARATION_COUNT);
    expect(Object.keys(SAMPLES).sort()).toEqual(ALL_PREFERENCES.map((d) => d.key).sort());
    for (const [key, values] of Object.entries(SAMPLES)) {
      expect(values.length, `${key} samples`).toBeGreaterThan(0);
    }
  });

  it("writePreference then readPreference returns what was written", () => {
    for (const def of ALL_PREFERENCES) {
      const scopeArg = scopeArgFor(def.scope);
      for (const value of SAMPLES[def.key] ?? []) {
        writePreference(def, value, scopeArg);
        expect(readPreference(def, scopeArg), `${def.key} = ${JSON.stringify(value)}`).toEqual(
          value,
        );
      }
    }
  });

  it("terminal.minimised round-trips a list of session ids", () => {
    const def = ALL_PREFERENCES.find((d) => d.key === "terminal.minimised");
    expect(def).toBeDefined();

    // Two scopes side by side: the global view's list never bleeds into a project's.
    writePreference(def!, ["sess-1", "sess-2"], "__all__");
    writePreference(def!, ["sess-3"], PROJECT);

    expect(readPreference(def!, "__all__")).toEqual(["sess-1", "sess-2"]);
    expect(readPreference(def!, PROJECT)).toEqual(["sess-3"]);
  });

  it("a portable write leaves the document hand-readable", () => {
    // The other half of the bridge's contract, and the reason it cannot simply
    // store every value as its JSON text: a human opens this file. A boolean is
    // `true`, a width is `240`, and a string-valued preference is its own text.
    for (const def of ALL_PREFERENCES) {
      if (!def.portable) continue;
      const scopeArg = scopeArgFor(def.scope);
      for (const value of SAMPLES[def.key] ?? []) {
        writePreference(def, value, scopeArg);
        const stored = globals.__PAVILIO_PREFS__?.[
          scopeArg === undefined ? def.key : `${def.key}@${scopeArg}`
        ];
        if (typeof value === "boolean" || typeof value === "number") {
          expect(stored, `${def.key} = ${JSON.stringify(value)}`).toEqual(value);
        }
        if (typeof value === "string" && def.codec.storesText === true) {
          expect(stored, `${def.key} = ${JSON.stringify(value)}`).toBe(value);
        }
      }
    }
  });
});
