import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ALL_PREFERENCES, preferences } from "../declarations";
import {
  __resetPreferenceStoreForTests,
  readPreference,
  writePreference,
} from "../store";

/**
 * The portability table from `design.md`, transcribed by hand. It is
 * deliberately a second copy of the decision: reading the registry and
 * comparing it against itself would assert nothing at all.
 */
const PORTABLE = [
  "activityLed",
  "alerts.durationSeconds",
  "composer.shortcuts",
  "fileViewer.diffLayout",
  "repos.storyLanguage",
  "fileList.paneWidth",
  "fileList.sidebarCollapsed",
  "fileList.sort",
  "git.viewMode",
  "home.actions",
  "home.groupFilter",
  "keepAwake",
  "layout.focus",
  "phonebox",
  "plans.runBanner.expanded",
  "plans.runBanner.launcher",
  "plans.taskPrompt",
  "plans.taskPrompt.override",
  "project.color",
  "project.defaultAgent",
  "project.language",
  "project.mark",
  "project.runAgents",
  "project.runLauncher",
  "projects.favorites",
  "repos.prFilter",
  "repos.tree.paneWidth",
  "repos.view",
  "research.spikesRoot",
  "search.includeArchived",
  "shell.groupCollapsed",
  "shell.leftSidebar.expanded",
  "shell.leftSidebar.width",
  "shell.project.expanded",
  "shell.research.collapsed",
  "shell.rightSidebar.expanded",
  "shell.rightSidebar.section.expanded",
  "shell.rightSidebar.width",
  "shell.projectsCollapsed",
  "shell.sidebarOrder",
  "shell.starredCollapsed",
  "shell.starredOrder",
  "speech.answerPane.autoOpen",
  "speech.answerPane.opacityBottom",
  "speech.armPreloadPart",
  "speech.autoplayPart",
  "speech.engine",
  "speech.cascadeOrder",
  "speech.engineByProject",
  "speech.rateByProject",
  "speech.pageCacheEnabled",
  "speech.pronunciationByEngine",
  "speech.voice",
  "speech.voiceByProject",
  "terminal.drawer.open",
  "terminal.drawer.side",
  "terminal.drawer.width",
  "terminal.launchers",
  "terminal.maximized",
  "time.form.resetAutoOnSave",
  "time.report",
  "todo.view",
  "wiki.searchMinPages",
  "wiki.sessionStartIngest",
  "wiki.writerModel",
];

/**
 * Values that name something the other machine does not have — most of them a
 * live session id, with two exceptions. `notifications.on` names no session:
 * it pairs with a browser permission granted per device. `speech.answerComposer.height` and
 * `speech.answerPane.height` name no session at all; they are the speech
 * surface's two measurements, kept per browser because each is read against
 * THIS window's viewport — the composer's against the pane it is spent from,
 * the pane's against the terminal area it covers.
 *
 * Both are `project`-scoped as well as machine-local, and the two axes are
 * independent: the scope says how many of these a browser keeps, the
 * portability flag says whether any of them travels. A cell's pane is as tall
 * as the work in it wants — a repository read mostly through its answers
 * deserves a taller pane than one driven from the terminal — so the height is
 * remembered per project, and still never leaves this machine.
 */
const MACHINE_LOCAL = [
  "nav.lastFile",
  "nav.lastPath",
  "nav.lastReposQuery",
  "notifications.on",
  "preferences.readOnlyAlert.dismissed",
  "speech.answerComposer.height",
  "speech.answerPane.height",
  "speech.armedCell",
  "speech.modes",
  "speech.route",
  "terminal.focus",
  "terminal.grid",
  "terminal.minimised",
  "terminal.order",
];

/**
 * Rows the design's portability table names that nothing declares yet: no
 * code persists or resizes them today. Listed here so declaring one is a
 * one-line move into PORTABLE rather than a spurious red — which is what
 * `fileList.paneWidth`, the repo file trees' `repos.tree.paneWidth` and
 * finally the two sidebar widths have each been in turn.
 *
 * EMPTY, and kept rather than deleted: every row of the design's table is
 * declared as of `2026-09-21-panel-ui-polish` Task 4, so this is where the
 * next one goes. "the portable set matches the design's portability table"
 * filters it out of PORTABLE, so an empty list means the table and the
 * declarations must match exactly — the honest reading of "nothing is
 * outstanding".
 */
const NOT_YET_DECLARED: readonly string[] = [];

/**
 * `[key, default, scope]`, transcribed by hand from `declarations.ts` with
 * every value re-derived from the hook it replaces. A second copy on purpose:
 * derived from the registry it would assert nothing, which is exactly how nine
 * mutated defaults once passed green.
 */
const DEFAULTS: readonly [string, unknown, "global" | "project" | "repo"][] = [
  [
    "composer.shortcuts",
    [
      { label: "Yes", text: "yes" },
      { label: "OK", text: "ok" },
    ],
    "global",
  ],
  ["fileList.paneWidth", 288, "global"],
  ["fileList.sidebarCollapsed", false, "global"],
  ["fileList.sort", { sortKey: "date", sortDir: "desc" }, "global"],
  // `isOpen` reads `map[repoPath] !== false`, so an absent entry is OPEN.
  ["git.viewMode", "flat", "global"],
  // Off: a fresh browser shows the breadcrumb and title rows.
  ["layout.focus", false, "global"],
  ["nav.lastFile", null, "project"],
  ["nav.lastPath", null, "project"],
  ["nav.lastReposQuery", null, "project"],
  // Off until this device opts in: the permission it pairs with is per device.
  ["notifications.on", false, "global"],
  // Not dismissed until this tab dismisses it: the alert shows on every fresh tab.
  ["preferences.readOnlyAlert.dismissed", false, "global"],
  // Open until the chevron is pressed: an unset collapse preference is expanded.
  ["plans.runBanner.expanded", true, "global"],
  // `null` is "nothing picked yet": the banner takes the first runnable launcher.
  ["plans.runBanner.launcher", null, "global"],
  [
    "plans.taskPrompt",
    "pavilio-execute-plan Implement all tasks in {path}; done when every task is checked and tests + lint pass.",
    "global",
  ],
  // `null` is "no override": the read falls through to `plans.taskPrompt`.
  ["plans.taskPrompt.override", null, "project"],
  // `null` is "no pick": the project follows `plans.runBanner.launcher`.
  ["project.runLauncher", null, "project"],
  // `null` is "no pick": the project follows `repos.storyLanguage`.
  ["project.language", null, "project"],
  // `null` is "no pick": the project's old `project.runLauncher` pick is read instead.
  ["project.defaultAgent", null, "project"],
  ["project.runAgents", {}, "project"],
  ["projects.favorites", [], "global"],
  ["repos.view", "code", "project"],
  ["repos.prFilter", { preset: "review", author: null, repo: null }, "project"],
  ["fileViewer.diffLayout", "split", "global"],
  ["repos.storyLanguage", "en", "global"],
  ["alerts.durationSeconds", 15, "global"],
  ["project.color", "", "project"],
  ["project.mark", "", "project"],
  ["repos.tree.paneWidth", 280, "global"],
  ["search.includeArchived", true, "global"],
  ["shell.leftSidebar.expanded", true, "global"],
  // The two fixed sidebar widths the stylesheet used to carry, as numbers.
  ["shell.leftSidebar.width", 240, "global"],
  ["shell.project.expanded", false, "project"],
  ["research.spikesRoot", "~/git/prv/spikes", "global"],
  // Reporting off; the board address and look the firmware ships with.
  [
    "activityLed",
    { enabled: false, host: "192.168.10.156", port: 4210, colourAttention: "#00FF00", colourBusy: "#FF0000", brightness: 20, blinkMs: 150, pauseMs: 2000 },
    "global",
  ],
  // Off until this machine opts in.
  ["keepAwake", { enabled: false }, "global"],
  // Off, and no address: the bridge then looks for the Windows host.
  ["phonebox", { enabled: false, host: "" }, "global"],
  // Expanded until the Research header's chevron is pressed.
  ["shell.research.collapsed", false, "global"],
  ["shell.rightSidebar.expanded", true, "global"],
  ["shell.rightSidebar.section.expanded", true, "project"],
  ["shell.rightSidebar.width", 264, "global"],
  ["shell.sidebarOrder", { top: [], groups: {} }, "global"],
  ["shell.groupCollapsed", {}, "global"],
  [
    "home.actions",
    [
      {
        label: "Process meetings",
        runner: "claude",
        text: "pavilio-note-batch",
        project: "workspace",
        model: "sonnet",
      },
      {
        label: "Knowledge harvest",
        runner: "claude",
        text: "pavilio-wiki-ingest-knowledge",
        project: "workspace",
        model: "sonnet",
      },
    ],
    "global",
  ],
  ["home.groupFilter", null, "global"],
  ["shell.starredOrder", [], "global"],
  ["shell.starredCollapsed", false, "global"],
  ["shell.projectsCollapsed", false, "global"],
  // Per project, both of them: how much of a cell you hand to the answer is a
  // fact about the work, not a habit the whole panel shares.
  ["speech.answerComposer.height", 62, "project"],
  ["speech.answerPane.autoOpen", true, "global"],
  // Not a height so much as the word "full": taller than any terminal area, so
  // the pane clamps to the area it is in and an unresized one covers it.
  ["speech.answerPane.height", 4000, "project"],
  // Fully opaque: an untouched project renders today's solid answer pane.
  ["speech.answerPane.opacityBottom", 100, "global"],
  ["speech.armPreloadPart", "whole", "global"],
  ["speech.autoplayPart", "section", "global"],
  ["speech.armedCell", null, "global"],
  ["speech.modes", null, "global"],
  ["speech.engine", "edge", "global"],
  ["speech.route", "auto", "global"],
  // On: synthesized page units are written to the page audio cache, as before the toggle.
  ["speech.pageCacheEnabled", true, "global"],
  [
    "speech.cascadeOrder",
    [
      { id: "openai", on: true },
      { id: "pocket", on: true },
      { id: "kokoro", on: true },
      { id: "elevenlabs", on: true },
      { id: "cartesia", on: true },
      { id: "speechify", on: true },
      { id: "azure", on: true },
      { id: "edge", on: true },
      { id: "pocket-pl", on: false },
    ],
    "global",
  ],
  ["speech.pronunciationByEngine", {}, "global"],
  ["speech.voice", { edge: "en-GB-RyanNeural" }, "global"],
  ["speech.engineByProject", {}, "global"],
  ["speech.rateByProject", {}, "global"],
  ["speech.voiceByProject", {}, "global"],
  ["terminal.drawer.open", false, "global"],
  ["terminal.drawer.side", "left", "global"],
  ["terminal.drawer.width", 480, "global"],
  ["terminal.focus", null, "project"],
  ["terminal.grid", [], "project"],
  [
    "terminal.launchers",
    [
      { name: "claude", command: "claude", runLoop: "/goal {prompt}" },
      { name: "codex", command: "codex", runLoop: "/goal {prompt}" },
      {
        name: "opencode",
        command: "opencode",
        promptFlag: "--prompt",
        runLoop: "{prompt}",
      },
    ],
    "global",
  ],
  ["terminal.maximized", false, "project"],
  ["terminal.minimised", [], "project"],
  ["terminal.order", [], "project"],
  ["time.form.resetAutoOnSave", false, "project"],
  [
    "time.report",
    { period: "this-week", format: "text", detail: "detailed" },
    "project",
  ],
  ["todo.view", "list", "global"],
  // On unless the user opts out: design.md's Cost section names `false` as the escape hatch.
  ["wiki.sessionStartIngest", true, "global"],
  ["wiki.writerModel", "haiku", "global"],
  ["wiki.searchMinPages", 300, "global"],
];

function keyOf(key: string) {
  const def = ALL_PREFERENCES.find((d) => d.key === key);
  if (!def) throw new Error(`no declaration for "${key}"`);
  return def;
}

describe("the declaration table", () => {
  it("every declared key is unique", () => {
    const keys = ALL_PREFERENCES.map((d) => d.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("no declared key embeds a scope separator", () => {
    // `storageKey` joins key and scope argument with "@". A key carrying one of
    // its own would make `shell.project.expanded@a@b` ambiguous to any reader.
    expect(ALL_PREFERENCES.filter((d) => d.key.includes("@"))).toEqual([]);
  });

  it("speech.engine is a portable global preference defaulting to edge", () => {
    const engine = keyOf("speech.engine");
    expect(engine).toBe(preferences.speechEngine);
    expect(engine.scope).toBe("global");
    expect(engine.portable).toBe(true);
    expect(engine.default).toBe("edge");
    // `str`: any stored string arrives intact; `voices.ts` maps an engine
    // anytts does not list onto the default.
    expect(engine.codec.parse("anything")).toBe("anything");
  });

  it("speech.route is a non-portable global preference defaulting to auto", () => {
    const route = keyOf("speech.route");
    expect(route).toBe(preferences.speechRoute);
    expect(route.scope).toBe("global");
    // Whether this browser reaches Edge directly is a fact about the device.
    expect(route.portable).toBe(false);
    expect(route.default).toBe("auto");
    // `str`: `synth.ts` maps an unknown stored route onto auto.
    expect(route.codec.parse("anything")).toBe("anything");
  });

  it("terminal.minimised is a project-scoped machine-local list", () => {
    const minimised = keyOf("terminal.minimised");
    expect(minimised).toBe(preferences.terminalMinimised);
    // Scoped like `terminal.grid`: a project name, or "__all__" for the global view.
    expect(minimised.scope).toBe("project");
    // Session ids are machine-local.
    expect(minimised.portable).toBe(false);
    expect(minimised.default).toEqual([]);
  });

  it("session-scoped preferences are declared non-portable", () => {
    // Each of these names a live session id — meaningless on another machine,
    // and the one class of value that must never reach the committed file.
    for (const key of [
      "terminal.focus",
      "terminal.order",
      "terminal.grid",
      "terminal.minimised",
      "speech.armedCell",
      "speech.modes",
      "nav.lastPath",
      "nav.lastFile",
      "nav.lastReposQuery",
    ]) {
      expect(keyOf(key).portable).toBe(false);
    }
  });

  it("sidebar order and group collapse are portable", () => {
    expect(preferences.sidebarOrder.key).toBe("shell.sidebarOrder");
    expect(preferences.sidebarOrder.portable).toBe(true);
    expect(preferences.groupCollapsed.key).toBe("shell.groupCollapsed");
    expect(preferences.groupCollapsed.portable).toBe(true);
    const order = preferences.sidebarOrder.codec;
    expect(() => order.parse("[]")).toThrow();
    expect(
      order.parse('{"top":["g:A",5],"groups":{"A":["x",null],"B":3}}'),
    ).toEqual({
      top: ["g:A"],
      groups: { A: ["x"] },
    });
    const collapsed = preferences.groupCollapsed.codec;
    expect(() => collapsed.parse("[]")).toThrow();
    expect(collapsed.parse('{"A":true,"B":"no"}')).toEqual({ A: true });
  });

  it("the portable set matches the design's portability table", () => {
    const portable = ALL_PREFERENCES.filter((d) => d.portable).map(
      (d) => d.key,
    );
    const local = ALL_PREFERENCES.filter((d) => !d.portable).map((d) => d.key);

    // Everything the table names is declared...
    expect(portable.sort()).toEqual(
      [...PORTABLE].filter((k) => !NOT_YET_DECLARED.includes(k)).sort(),
    );
    expect(local.sort()).toEqual([...MACHINE_LOCAL].sort());
    // ...and nothing is declared that the table does not name. Stated as a
    // subset rather than a length, so that moving a key out of
    // NOT_YET_DECLARED is the whole diff when its feature lands.
    for (const key of portable) expect(PORTABLE).toContain(key);
    for (const key of local) expect(MACHINE_LOCAL).toContain(key);
  });

  it("session-backed navigation preferences declare browserStore: session", () => {
    // `lastPath.ts` uses sessionStorage, so routing these to localStorage
    // would break panel-shell spec.md's "a second browser tab keeps its own
    // independent bookmark, and a fully closed browser starts fresh".
    for (const key of ["nav.lastPath", "nav.lastFile", "nav.lastReposQuery"]) {
      expect(keyOf(key).browserStore, key).toBe("session");
    }
    // The read-only alert's dismissal lasts one tab session by design: a new
    // tab while the file is still read-only must say so again.
    expect(keyOf("preferences.readOnlyAlert.dismissed").browserStore).toBe(
      "session",
    );

    // The tier stays narrow: nothing else opts in, and every opt-in is
    // machine-local (a portable value has no browser store to choose).
    const session = ALL_PREFERENCES.filter((d) => d.browserStore !== undefined);
    expect(session.map((d) => d.key).sort()).toEqual([
      "nav.lastFile",
      "nav.lastPath",
      "nav.lastReposQuery",
      "preferences.readOnlyAlert.dismissed",
    ]);
    expect(session.filter((d) => d.portable)).toEqual([]);
  });

  it("every declaration's default and scope match a hand-written table", () => {
    // AC 4, and the only test that bites it: nine mutated defaults once passed green because every other
    // assertion here reads the registry and compares it against itself.
    // Transcribed by hand from the declarations, each value re-derived from
    // the hook it replaces. Do NOT generate this from `ALL_PREFERENCES`.
    for (const [key, value, scope] of DEFAULTS) {
      const def = keyOf(key);
      expect(def.default, `${key} default`).toEqual(value);
      expect(def.scope, `${key} scope`).toBe(scope);
    }
    // Deliberately strict, unlike the portability list: a new declaration is
    // exactly the moment its default is worth pinning, so landing one without
    // a row here should fail.
    expect(ALL_PREFERENCES.map((d) => d.key).sort()).toEqual(
      DEFAULTS.map(([key]) => key).sort(),
    );
  });
});

/**
 * The three declarations the speech surface adds, asserted through the store
 * rather than off the table above: "the default is 62" is a fact about the
 * declaration, but "nothing stored yields the three launchers" is a fact about
 * what a reader gets, and only a read proves it.
 */
type PrefGlobals = { __PAVILIO_PREFS__?: Record<string, unknown> };
const globals = globalThis as unknown as PrefGlobals;

/** Two projects, so that "per project" is a claim about telling them apart. */
const ALPHA = "alpha";
const BETA = "beta";

describe("the launcher list and the answer composer", () => {
  beforeEach(() => {
    globals.__PAVILIO_PREFS__ = { version: 1 };
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("{}", { status: 200 })),
    );
  });

  afterEach(() => {
    delete globals.__PAVILIO_PREFS__;
    localStorage.clear();
    sessionStorage.clear();
    __resetPreferenceStoreForTests();
    vi.unstubAllGlobals();
  });

  it("terminalLaunchers defaults to claude, codex and opencode in order", () => {
    // Written out rather than compared against `DEFAULT_TERMINAL_LAUNCHERS`:
    // that export IS the declared default, so comparing it to itself would
    // assert nothing — including that the order survived the read.
    expect(readPreference(preferences.terminalLaunchers)).toEqual([
      { name: "claude", command: "claude", runLoop: "/goal {prompt}" },
      { name: "codex", command: "codex", runLoop: "/goal {prompt}" },
      {
        name: "opencode",
        command: "opencode",
        promptFlag: "--prompt",
        runLoop: "{prompt}",
      },
    ]);
  });

  it("terminalLaunchers round-trips entries, order, names and commands", () => {
    // Deliberately unlike the default in every respect a JSON codec could lose:
    // a different order, a name that is not its command, and commands carrying
    // arguments and spaces.
    const launchers = [
      { name: "opencode", command: "opencode" },
      { name: "resume", command: "codex resume --last" },
      { name: "claude", command: "claude --dangerously-skip-permissions" },
    ];

    writePreference(preferences.terminalLaunchers, launchers);

    expect(readPreference(preferences.terminalLaunchers)).toEqual(launchers);
  });

  it("there is no composer-enabled preference", () => {
    // The switch is gone: the composer is always shown. The removed names are
    // built from parts so no source line still spells the retired identifier.
    const removedName = ["answer", "Composer", "Enabled"].join("");
    const removedKey = ["speech", "answerComposer", "on"].join(".");
    expect(Object.keys(preferences)).not.toContain(removedName);
    expect(ALL_PREFERENCES.map((p) => p.key)).not.toContain(removedKey);
  });

  it("answerComposerHeight is the first pane measurement declared non-portable", () => {
    const def = keyOf("speech.answerComposer.height");
    expect(def.portable).toBe(false);
    // The local tier, not the narrower session one: a remembered height should
    // survive closing the browser.
    expect(def.browserStore).toBeUndefined();

    writePreference(preferences.answerComposerHeight, 120, ALPHA);

    // On this machine, and nowhere else — the workspace file is untouched.
    // The stored key carries the project it was measured in, because the
    // declaration is `project`-scoped.
    expect(localStorage.getItem(`speech.answerComposer.height@${ALPHA}`)).toBe(
      "120",
    );
    expect(globals.__PAVILIO_PREFS__).toEqual({ version: 1 });
  });
});

/**
 * The speech surface's two heights, read and written the way the panes do.
 *
 * Asserted through the store rather than off the declaration table above: that
 * the scope reads `"project"` is a fact about the table, while "a height
 * measured in one project leaves the other one's alone" is a fact about what a
 * reader gets, and only a write followed by two reads proves it.
 */
describe("the answer surface's heights are kept per project", () => {
  beforeEach(() => {
    globals.__PAVILIO_PREFS__ = { version: 1 };
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("{}", { status: 200 })),
    );
  });

  afterEach(() => {
    delete globals.__PAVILIO_PREFS__;
    localStorage.clear();
    sessionStorage.clear();
    __resetPreferenceStoreForTests();
    vi.unstubAllGlobals();
  });

  it("keeps a composer height per project", () => {
    writePreference(preferences.answerComposerHeight, 148, ALPHA);

    expect(readPreference(preferences.answerComposerHeight, ALPHA)).toBe(148);
    // The other project never asked for a taller box, and does not get one.
    expect(readPreference(preferences.answerComposerHeight, BETA)).toBe(62);
    // The project is in the KEY, which is the mechanism that keeps them apart
    // — asserted so that a scope quietly reverted to `global` fails here with
    // the reason rather than only as a puzzling shared height.
    expect(localStorage.getItem(`speech.answerComposer.height@${ALPHA}`)).toBe(
      "148",
    );
    expect(localStorage.getItem("speech.answerComposer.height")).toBeNull();
  });

  it("keeps an answer pane height per project", () => {
    writePreference(preferences.answerPaneHeight, 412, ALPHA);

    expect(readPreference(preferences.answerPaneHeight, ALPHA)).toBe(412);
    // 4000 is the declared "full", written out rather than read back off the
    // declaration: comparing the registry against itself would assert nothing.
    expect(readPreference(preferences.answerPaneHeight, BETA)).toBe(4000);
    expect(localStorage.getItem(`speech.answerPane.height@${ALPHA}`)).toBe(
      "412",
    );
    expect(localStorage.getItem("speech.answerPane.height")).toBeNull();
  });

  it("writes neither height to the portable document", () => {
    writePreference(preferences.answerComposerHeight, 148, ALPHA);
    writePreference(preferences.answerPaneHeight, 412, ALPHA);

    // Becoming `project`-scoped is a change to how many of these a browser
    // keeps, never to whether one of them travels. A height measured against
    // this window is a lie on a machine with a different one, so the workspace
    // file stays exactly as it booted.
    expect(globals.__PAVILIO_PREFS__).toEqual({ version: 1 });
    expect(keyOf("speech.answerComposer.height").portable).toBe(false);
    expect(keyOf("speech.answerPane.height").portable).toBe(false);
  });

  it("falls back to the declared default for a project with nothing stored", () => {
    // A project the user has never dragged either handle in reads the
    // declared defaults — 62, the two-line box, and the word "full" — rather
    // than inheriting whatever the last project was left at.
    expect(readPreference(preferences.answerComposerHeight, BETA)).toBe(62);
    expect(readPreference(preferences.answerPaneHeight, BETA)).toBe(4000);

    writePreference(preferences.answerComposerHeight, 148, ALPHA);
    writePreference(preferences.answerPaneHeight, 412, ALPHA);

    expect(readPreference(preferences.answerComposerHeight, BETA)).toBe(62);
    expect(readPreference(preferences.answerPaneHeight, BETA)).toBe(4000);
  });
});

/**
 * The single width the repo file trees share, asserted through the store
 * rather than off the table above: "the declaration says 280" is a fact about
 * the registry, while "a tree nobody has dragged opens at 280" is a fact about
 * what a reader gets, and only a read proves it.
 */
describe("the width the repo file trees share", () => {
  beforeEach(() => {
    globals.__PAVILIO_PREFS__ = { version: 1 };
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("{}", { status: 200 })),
    );
  });

  afterEach(() => {
    delete globals.__PAVILIO_PREFS__;
    localStorage.clear();
    sessionStorage.clear();
    __resetPreferenceStoreForTests();
    vi.unstubAllGlobals();
  });

  it("repoTreePaneWidth defaults to 280", () => {
    // 280 written out rather than read off the declaration: comparing the
    // registry against itself would assert nothing.
    expect(readPreference(preferences.repoTreePaneWidth)).toBe(280);
  });

  it("repoTreePaneWidth round-trips a stored width", () => {
    writePreference(preferences.repoTreePaneWidth, 344);

    expect(readPreference(preferences.repoTreePaneWidth)).toBe(344);
    // Portable and `global`: the width lands in the workspace document under
    // the bare key, with no scope argument appended.
    expect(globals.__PAVILIO_PREFS__).toEqual({
      version: 1,
      "repos.tree.paneWidth": 344,
    });
  });
});

describe("the alert display time", () => {
  beforeEach(() => {
    globals.__PAVILIO_PREFS__ = { version: 1 };
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("{}", { status: 200 })),
    );
  });

  afterEach(() => {
    delete globals.__PAVILIO_PREFS__;
    localStorage.clear();
    sessionStorage.clear();
    __resetPreferenceStoreForTests();
    vi.unstubAllGlobals();
  });

  it("defaults to 15 seconds", () => {
    expect(readPreference(preferences.alertsDurationSeconds)).toBe(15);
  });

  it("out-of-range stored values clamp to 2 and 60", () => {
    writePreference(preferences.alertsDurationSeconds, 0);
    expect(readPreference(preferences.alertsDurationSeconds)).toBe(2);
    writePreference(preferences.alertsDurationSeconds, 500);
    expect(readPreference(preferences.alertsDurationSeconds)).toBe(60);
    writePreference(preferences.alertsDurationSeconds, 30);
    expect(readPreference(preferences.alertsDurationSeconds)).toBe(30);
  });
});

describe("the wiki's preferences", () => {
  it("declares wiki preferences as portable", () => {
    // The CLI reads both straight off `.pavilio/preferences.json`, so a
    // machine-local declaration would be a value the CLI can never see.
    const ingest = keyOf("wiki.sessionStartIngest");
    expect(ingest.portable).toBe(true);
    expect(ingest.scope).toBe("global");
    expect(ingest.default).toBe(true);
    const model = keyOf("wiki.writerModel");
    expect(model.portable).toBe(true);
    expect(model.scope).toBe("global");
    expect(model.default).toBe("haiku");
    expect(preferences.wikiSessionStartIngest).toBe(ingest);
    expect(preferences.wikiWriterModel).toBe(model);
  });
});

describe("the Todo tab's view", () => {
  it("todo.view defaults to list", () => {
    // A machine preference (design.md D10): global, in the machine's preferences file.
    const view = keyOf("todo.view");
    expect(view).toBe(preferences.todoView);
    expect(view.scope).toBe("global");
    expect(view.portable).toBe(true);
    expect(view.default).toBe("list");
    expect(readPreference(preferences.todoView)).toBe("list");
    expect(view.codec.parse("columns")).toBe("columns");
  });
});

describe("the spikes root", () => {
  it("research.spikesRoot is declared global and portable with its default", () => {
    // `scripts/project spike-repo` reads it straight off `.pavilio/preferences.json`.
    const root = keyOf("research.spikesRoot");
    expect(root).toBe(preferences.researchSpikesRoot);
    expect(root.scope).toBe("global");
    expect(root.portable).toBe(true);
    expect(root.default).toBe("~/git/prv/spikes");
  });
});

describe("the sidebar's Research section", () => {
  it("research collapsed preference is declared global, portable, default false", () => {
    const collapsed = keyOf("shell.research.collapsed");
    expect(collapsed).toBe(preferences.researchSectionCollapsed);
    expect(collapsed.scope).toBe("global");
    expect(collapsed.portable).toBe(true);
    expect(collapsed.default).toBe(false);
    // Unset reads false: the section opens expanded.
    expect(readPreference(preferences.researchSectionCollapsed)).toBe(false);
  });
});

describe("the focus layout and the answer opacity", () => {
  beforeEach(() => {
    globals.__PAVILIO_PREFS__ = { version: 1 };
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("{}", { status: 200 })),
    );
  });

  afterEach(() => {
    delete globals.__PAVILIO_PREFS__;
    localStorage.clear();
    sessionStorage.clear();
    __resetPreferenceStoreForTests();
    vi.unstubAllGlobals();
  });

  it("declares focusLayout as a global portable boolean defaulting to false", () => {
    const focus = keyOf("layout.focus");
    expect(focus).toBe(preferences.focusLayout);
    expect(focus.scope).toBe("global");
    expect(focus.portable).toBe(true);
    expect(focus.default).toBe(false);
    expect(focus.codec.parse("true")).toBe(true);
    expect(focus.codec.parse("false")).toBe(false);
    expect(readPreference(preferences.focusLayout)).toBe(false);
  });

  it("answer opacity is declared global and portable", () => {
    const opacity = keyOf("speech.answerPane.opacityBottom");
    expect(opacity).toBe(preferences.answerOpacityBottom);
    expect(opacity.scope).toBe("global");
    expect(opacity.portable).toBe(true);
    expect(opacity.default).toBe(100);

    writePreference(preferences.answerOpacityBottom, 40);
    expect(readPreference(preferences.answerOpacityBottom)).toBe(40);
    // Portable: the value lands in the workspace document under the bare key.
    expect(globals.__PAVILIO_PREFS__).toEqual({
      version: 1,
      "speech.answerPane.opacityBottom": 40,
    });
  });

  it("old project-scoped value is ignored", () => {
    globals.__PAVILIO_PREFS__ = {
      version: 1,
      [`speech.answerPane.opacityBottom@${ALPHA}`]: 40,
    };
    expect(readPreference(preferences.answerOpacityBottom)).toBe(100);
  });

  it("out of range yields 100", () => {
    // Written straight into the document, the way a hand edit would land.
    for (const stored of [-1, 101, 500, "abc", "", null, true, { n: 40 }]) {
      __resetPreferenceStoreForTests();
      globals.__PAVILIO_PREFS__ = {
        version: 1,
        "speech.answerPane.opacityBottom": stored,
      };
      expect(
        readPreference(preferences.answerOpacityBottom),
        String(stored),
      ).toBe(100);
    }
    // The bounds themselves are values, not fallbacks.
    for (const stored of [0, 55, 100]) {
      __resetPreferenceStoreForTests();
      globals.__PAVILIO_PREFS__ = {
        version: 1,
        "speech.answerPane.opacityBottom": stored,
      };
      expect(readPreference(preferences.answerOpacityBottom)).toBe(stored);
    }
  });

  it("no wide-mode preference is declared", () => {
    expect(ALL_PREFERENCES.find((d) => d.key === "view.wide")).toBeUndefined();
    expect("wideMode" in preferences).toBe(false);
  });
});
