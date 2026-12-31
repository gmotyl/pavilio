import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bool } from "../codecs";
import { ALL_PREFERENCES } from "../declarations";
import {
  PREFERENCE_PATCH_DEBOUNCE_MS,
  __resetPreferenceStoreForTests,
  clearPreference,
  readPreference,
  writePreference,
} from "../store";
import { definePreference, storageKey, type PreferenceDef } from "../types";

/**
 * The one test that must outlive any refactor of the store: a value naming a
 * LIVE SESSION must never reach `.pavilio/preferences.json`.
 *
 * That file is committed to a notes repo and carried to another machine, where
 * a session id names a session that does not exist — the focused terminal, the
 * session order, the grid's tiling, and the armed speech cell all have that
 * shape. The mirror-image failure is just as real: a portable value written
 * into `localStorage` instead never travels at all, and looks fine on the
 * machine that wrote it.
 *
 * WHY IT IS DRIVEN FROM `ALL_PREFERENCES`. A hand-written list of session-keyed
 * declarations guards only the ones someone remembered to add, and the entry
 * that gets forgotten is the one added under time pressure — exactly the case
 * this exists for. Every declaration in the registry is written through the
 * store here, and `FIXTURES` is asserted to cover the registry exactly, so a
 * declaration added later is covered automatically or turns this red on the
 * commit that adds it.
 *
 * WHY THE COUNTS ARE ASSERTED. A registry-driven loop that iterates nothing
 * passes. So does one over a registry that has accidentally become all one
 * tier. The count, and the floor on each of the three tiers, are what stop
 * this from being a test that can only pass.
 *
 * WHY `clearPreference` IS IN EVERY LOOP. It was outside this file entirely,
 * and that halved the guard: making `clearPreference` always take the portable
 * branch left all eight tests green, while a `terminal.focus` delete went
 * straight into the workspace file. It is a live path, not a corner —
 * `useTerminalOrdering.ts` calls it from a MOUNT effect whenever a scope has no
 * tiling, which is every first visit to a project. So each tier loop writes,
 * asserts, then clears and asserts again.
 */

type PrefGlobals = { __PAVILIO_PREFS__?: Record<string, unknown> };
const globals = globalThis as unknown as PrefGlobals;

/** The document as `GET /api/preferences.js` injects it when nothing is stored. */
const BOOT_DOC: Record<string, unknown> = { version: 1 };

interface Fixture {
  /** A representative value of this declaration's own type. */
  value: unknown;
  /** Required for every `project`- or `repo`-scoped declaration. */
  scopeArg?: string;
}

/**
 * One representative value per declaration, keyed by the declaration's key.
 *
 * Written by hand, and deliberately so: the point is to push a REAL value of
 * each declaration's own shape through its own codec. Deriving the value from
 * the declared default would write the default back and could pass against a
 * store that does nothing at all.
 *
 * The scope argument matters as much as the value. `storageKey` throws on a
 * missing one, and a declaration whose write threw is a declaration this guard
 * never checked — which is why `FIXTURES` is asserted to cover the registry
 * exactly and why every write below is expected to land.
 */
const FIXTURES: Record<string, Fixture> = {
  // ── Shell ────────────────────────────────────────────────────────────────
  "shell.leftSidebar.expanded": { value: false },
  "shell.leftSidebar.width": { value: 312 },
  "shell.rightSidebar.expanded": { value: false },
  "shell.rightSidebar.width": { value: 336 },
  "shell.rightSidebar.section.expanded": { value: false, scopeArg: "skills" },
  "shell.project.expanded": { value: true, scopeArg: "pavilio" },
  "shell.research.collapsed": { value: true },
  "layout.focus": { value: true },

  // ── File list and project lists ──────────────────────────────────────────
  "fileList.sort": { value: { sortKey: "name", sortDir: "asc" } },
  "fileList.sidebarCollapsed": { value: true },
  "fileList.paneWidth": { value: 344 },
  "projects.favorites": { value: ["pavilio", "tailspin"] },
  "shell.sidebarOrder": { value: { top: ["g:Fabrikam", "p:pavilio"], groups: { Fabrikam: ["anytts"] } } },
  "shell.groupCollapsed": { value: { Fabrikam: true } },
  "home.actions": {
    value: [{ label: "Go", runner: "shell", text: "ls", project: "pavilio" }],
  },
  "home.groupFilter": { value: "Fabrikam" },
  "shell.starredOrder": { value: ["pavilio", "anytts"] },
  "shell.starredCollapsed": { value: true },
  "shell.projectsCollapsed": { value: true },
  "repos.view": { value: "prs", scopeArg: "pavilio" },
  "repos.prFilter": { value: { preset: "mine", author: "gmotyl", repo: "shop-web" }, scopeArg: "pavilio" },
  "fileViewer.diffLayout": { value: "unified" },
  "repos.storyLanguage": { value: "pl" },
  "search.includeArchived": { value: false },

  // ── Git ──────────────────────────────────────────────────────────────────
  "git.viewMode": { value: "tree" },
  "repos.tree.paneWidth": { value: 360 },
  "alerts.durationSeconds": { value: 30 },
  "project.color": { value: "#112233", scopeArg: "pavilio" },
  "project.mark": { value: "emoji:🚀", scopeArg: "pavilio" },

  // ── Plans ────────────────────────────────────────────────────────────────
  "plans.taskPrompt": { value: "Finish {change}; stop when {path} is fully checked." },
  "plans.taskPrompt.override": { value: "Only the UI tasks of {change}.", scopeArg: "pavilio" },
  "plans.runBanner.expanded": { value: false },
  "plans.runBanner.launcher": { value: "codex" },
  "project.runLauncher": { value: "opencode", scopeArg: "pavilio" },
  "project.language": { value: "pl", scopeArg: "pavilio" },
  "project.defaultAgent": { value: { cli: "claude", model: "opus" }, scopeArg: "pavilio" },
  "project.runAgents": { value: { "todo.grill": { cli: "codex" } }, scopeArg: "pavilio" },

  // ── Terminal ─────────────────────────────────────────────────────────────
  "terminal.drawer.open": { value: true },
  "terminal.drawer.side": { value: "right" },
  "terminal.drawer.width": { value: 520 },
  "terminal.launchers": {
    value: [
      { name: "claude", command: "claude" },
      { name: "resume", command: "codex resume --last" },
    ],
  },
  "terminal.maximized": { value: true, scopeArg: "pavilio" },

  // ── Machine local: values naming a live session ──────────────────────────
  "terminal.focus": { value: "sess-7f3a91c4", scopeArg: "pavilio" },
  "terminal.order": { value: ["sess-7f3a91c4", "sess-0b2e55d1"], scopeArg: "pavilio" },
  "terminal.grid": {
    value: [{ sessionId: "sess-7f3a91c4", x: 0, y: 0, w: 48, h: 48 }],
    scopeArg: "__all__",
  },
  "terminal.minimised": { value: ["sess-0b2e55d1"], scopeArg: "__all__" },

  // ── Speech ───────────────────────────────────────────────────────────────
  "speech.engine": { value: "edge" },
  "speech.voice": { value: { edge: "en-GB-RyanNeural" } },
  "speech.voiceByProject": { value: { pavilio: { edge: "en-US-EmmaMultilingualNeural" } } },
  "speech.engineByProject": { value: { pavilio: "pocket-pl" } },
  "speech.rateByProject": { value: { pavilio: 1.5 } },
  "speech.cascadeOrder": { value: [{ id: "edge", on: true }, { id: "azure", on: false }] },
  "speech.pronunciationByEngine": { value: { edge: false, elevenlabs: true } },
  "speech.answerPane.autoOpen": { value: true },
  "speech.pageCacheEnabled": { value: false },
  "speech.autoplayPart": { value: "body" },
  "speech.armPreloadPart": { value: "section" },
  "composer.shortcuts": {
    value: [
      { label: "Go on", text: "continue" },
      { label: "Yes", text: "yes" },
    ],
  },
  // Non-portable, and two of the entries on that tier naming no session: the
  // speech surface's measurements, each read against this window's viewport.
  // `project`-scoped as well, so each needs a scope argument. The two axes are
  // independent — the scope says how many of these a browser keeps, the
  // portability flag says whether any of them travels — and a height that is
  // remembered per project must still never leave this machine.
  "speech.answerComposer.height": { value: 148, scopeArg: "pavilio" },
  "speech.answerPane.height": { value: 412, scopeArg: "pavilio" },
  "speech.answerPane.opacityBottom": { value: 40 },
  "speech.armedCell": { value: "sess-0b2e55d1" },
  "speech.modes": { value: { "sess-0b2e55d1": "autoplay" } },
  // Non-portable and naming no session: whether this browser can reach the
  // Edge service directly is a fact about the device.
  "speech.route": { value: "server" },

  // ── Notifications ────────────────────────────────────────────────────────
  // Non-portable and naming no session: the browser permission it pairs with
  // is granted per device.
  "notifications.on": { value: true },

  // ── Navigation memory (the session tier) ─────────────────────────────────
  "nav.lastPath": { value: "/project/pavilio/notes?note=a.md", scopeArg: "pavilio" },
  "nav.lastFile": { value: "/abs/plan.md", scopeArg: "pavilio:plans" },
  "nav.lastReposQuery": { value: "preferences", scopeArg: "pavilio" },
  // Whether this tab has dismissed the read-only alert: the tab session is the
  // whole lifetime of that answer, so it lives in the session tier too.
  "preferences.readOnlyAlert.dismissed": { value: true },

  // ── Time ─────────────────────────────────────────────────────────────────
  "time.report": {
    value: { period: "last-week", format: "markdown", detail: "daily" },
    scopeArg: "pavilio",
  },
  "time.form.resetAutoOnSave": { value: true, scopeArg: "pavilio" },

  // ── Todo ─────────────────────────────────────────────────────────────────
  "todo.view": { value: "columns" },

  // ── Wiki ─────────────────────────────────────────────────────────────────
  "wiki.sessionStartIngest": { value: false },
  "wiki.writerModel": { value: "sonnet" },
  "wiki.searchMinPages": { value: 500 },

  // ── Research ─────────────────────────────────────────────────────────────
  "research.spikesRoot": { value: "~/code/spikes" },

  // ── Activity LED ─────────────────────────────────────────────────────────
  "activityLed": {
    value: { enabled: true, host: "10.0.0.7", port: 4211, colourAttention: "#00FF00", colourBusy: "#FF0000", brightness: 50, blinkMs: 200, pauseMs: 3000 },
  },

  // ── Keep awake ───────────────────────────────────────────────────────────
  "keepAwake": { value: { enabled: true } },

  // ── PhoneBox ─────────────────────────────────────────────────────────────
  "phonebox": { value: { enabled: true, host: "192.0.2.7" } },
};

/**
 * The fixture for `def`, or a throw naming the declaration. Never a skip: a
 * declaration quietly passed over is precisely the hole this guard exists to
 * close, so the absence of a fixture has to be louder than a green.
 */
function fixtureFor(def: PreferenceDef<unknown>): Fixture {
  const fixture = FIXTURES[def.key];
  if (!fixture) throw new Error(`no fixture for declaration "${def.key}"`);
  return fixture;
}

/** The browser store a non-portable declaration is supposed to use. */
function expectedStore(def: PreferenceDef<unknown>): Storage {
  return def.browserStore === "session" ? sessionStorage : localStorage;
}

let fetchMock: ReturnType<typeof vi.fn>;

/**
 * A fresh world: an empty-but-present injected document, both browser stores
 * cleared, no write still waiting on the debounce, and a fetch spy that has
 * seen nothing. Called before every declaration inside the loops, so one
 * declaration's PATCH can never be counted against the next one's.
 */
function resetWorld(): void {
  __resetPreferenceStoreForTests();
  localStorage.clear();
  sessionStorage.clear();
  globals.__PAVILIO_PREFS__ = { ...BOOT_DOC };
  fetchMock = vi.fn(async () => new Response("{}", { status: 200 }));
  vi.stubGlobal("fetch", fetchMock);
}

/** Every URL the page asked for since the last reset. */
function requestedUrls(): string[] {
  return fetchMock.mock.calls.map((call) => String(call[0]));
}

beforeEach(() => {
  vi.useFakeTimers();
  resetWorld();
});

afterEach(() => {
  delete globals.__PAVILIO_PREFS__;
  __resetPreferenceStoreForTests();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  localStorage.clear();
  sessionStorage.clear();
});

describe("the registry this guard is driven from", () => {
  it("covers every declaration, with a scope argument wherever one is needed", () => {
    const declared = ALL_PREFERENCES.map((def) => def.key).sort();
    const covered = Object.keys(FIXTURES).sort();

    // Both directions: a missing fixture is a declaration that would go
    // unchecked, and a stale one is a declaration that has been renamed or
    // removed while this file went on claiming to cover it.
    expect(covered).toEqual(declared);
    expect(new Set(declared).size).toBe(declared.length);

    // A `project`/`repo` declaration written with no scope argument throws in
    // `storageKey` — and a throw inside a loop reads as "the guard covered it"
    // only if nobody looks. Pin the pairing instead.
    const mismatched = ALL_PREFERENCES.filter((def) => {
      const hasArg = FIXTURES[def.key]?.scopeArg !== undefined;
      return def.scope === "global" ? hasArg : !hasArg;
    });
    expect(mismatched.map((def) => `${def.key} (${def.scope})`)).toEqual([]);
  });

  it("holds both tiers, at the size the portability table describes", () => {
    const portable = ALL_PREFERENCES.filter((def) => def.portable);
    const machineLocal = ALL_PREFERENCES.filter((def) => !def.portable);
    const sessionTier = machineLocal.filter((def) => def.browserStore === "session");

    // A loop over an empty registry asserts nothing, and neither does one over
    // a registry that has become all one tier.
    expect(ALL_PREFERENCES.length).toBe(79);
    expect(portable.length).toBe(65);
    expect(machineLocal.length).toBe(14);
    expect(sessionTier.length).toBe(4);
    // The portable arm of the union forbids `browserStore`; this says the
    // shipped table agrees with it, not merely that it type-checked.
    expect(portable.filter((def) => def.browserStore !== undefined)).toEqual([]);
  });

  it("writes a value each declaration's own codec round-trips", () => {
    // A fixture the codec mangles would still be "written", and the tier
    // assertions below would still pass — while proving nothing about a real
    // value. Every fixture has to survive its own serialize/parse pair.
    const broken = ALL_PREFERENCES.filter((def) => {
      const { value } = fixtureFor(def);
      try {
        return JSON.stringify(def.codec.parse(def.codec.serialize(value))) !== JSON.stringify(value);
      } catch {
        return true;
      }
    });

    expect(broken.map((def) => def.key)).toEqual([]);
  });
});

describe("the machine-local guard", () => {
  it("no non-portable preference ever reaches the server", () => {
    const machineLocal = ALL_PREFERENCES.filter((def) => !def.portable);
    expect(machineLocal.length).toBeGreaterThan(0);

    for (const def of machineLocal) {
      resetWorld();
      const { value, scopeArg } = fixtureFor(def);
      const key = storageKey(def, scopeArg);

      writePreference(def, value, scopeArg);
      // Well past the debounce: a PATCH that merely arrived late would still
      // be a session id on its way to a committed file.
      vi.advanceTimersByTime(PREFERENCE_PATCH_DEBOUNCE_MS * 10);

      // The write LANDED — otherwise "no PATCH was issued" is vacuously true
      // of a write that never happened.
      expect({ key, raw: expectedStore(def).getItem(key) }).toEqual({
        key,
        raw: def.codec.serialize(value),
      });
      expect(readPreference(def, scopeArg)).toEqual(value);

      // Nothing was sent, to `/api/preferences` or anywhere else.
      expect(requestedUrls()).toEqual([]);
      // And the document is byte-for-byte what it booted as: no key added, and
      // none of its existing ones touched.
      expect(globals.__PAVILIO_PREFS__).toEqual(BOOT_DOC);

      // The DELETE half of the write surface. A `clearPreference` that took
      // the portable branch would PATCH a `null` for this key into the
      // workspace file — naming, in the file, the very session key the tier
      // exists to keep out of it.
      clearPreference(def, scopeArg);
      vi.advanceTimersByTime(PREFERENCE_PATCH_DEBOUNCE_MS * 10);

      expect({ key, raw: expectedStore(def).getItem(key) }).toEqual({ key, raw: null });
      expect(readPreference(def, scopeArg)).toEqual(def.default);
      expect(requestedUrls()).toEqual([]);
      expect(globals.__PAVILIO_PREFS__).toEqual(BOOT_DOC);
    }
  });

  it("no portable preference is mirrored into localStorage", async () => {
    const portable = ALL_PREFERENCES.filter((def) => def.portable);
    expect(portable.length).toBeGreaterThan(0);

    for (const def of portable) {
      resetWorld();
      const { value, scopeArg } = fixtureFor(def);
      const key = storageKey(def, scopeArg);

      writePreference(def, value, scopeArg);
      await vi.advanceTimersByTimeAsync(PREFERENCE_PATCH_DEBOUNCE_MS * 10);

      // The document changed, and by exactly this one key.
      expect(Object.keys(globals.__PAVILIO_PREFS__ ?? {}).sort()).toEqual(
        ["version", key].sort(),
      );
      expect(readPreference(def, scopeArg)).toEqual(value);

      // Exactly one PATCH, to the preferences route, carrying exactly that key.
      expect(requestedUrls()).toEqual(["/api/preferences"]);
      const init = fetchMock.mock.calls[0][1] as RequestInit;
      expect(init.method).toBe("PATCH");
      expect(Object.keys(JSON.parse(String(init.body)) as Record<string, unknown>)).toEqual([key]);

      // Not one byte on this machine. `length`, not a spy: a mirror written
      // under any key at all is still a value that will not travel.
      expect(localStorage.length).toBe(0);
      expect(sessionStorage.length).toBe(0);

      // And the delete travels the same way: out of the document, and onto
      // the wire as the `null` the server store reads as a delete. A
      // `clearPreference` that took the browser branch would leave the key in
      // the file forever, un-deletable from this machine.
      clearPreference(def, scopeArg);
      await vi.advanceTimersByTimeAsync(PREFERENCE_PATCH_DEBOUNCE_MS * 10);

      expect(Object.keys(globals.__PAVILIO_PREFS__ ?? {})).toEqual(["version"]);
      expect(readPreference(def, scopeArg)).toEqual(def.default);
      expect(requestedUrls()).toEqual(["/api/preferences", "/api/preferences"]);
      const clearInit = fetchMock.mock.calls[1][1] as RequestInit;
      expect(JSON.parse(String(clearInit.body))).toEqual({ [key]: null });
      expect(localStorage.length).toBe(0);
      expect(sessionStorage.length).toBe(0);
    }
  });

  it("a session-tier preference reaches sessionStorage and neither localStorage nor the server", () => {
    // The narrower machine-local tier, asserted on its own rather than folded
    // into "non-portable": routing one of these to `localStorage` keeps it off
    // the server — so the test above stays green — while breaking the two
    // clauses panel-shell's spec makes normative, that a second tab keeps its
    // own bookmark and a closed browser starts fresh.
    const sessionTier = ALL_PREFERENCES.filter(
      (def) => !def.portable && def.browserStore === "session",
    );
    expect(sessionTier.length).toBeGreaterThan(0);

    for (const def of sessionTier) {
      resetWorld();
      const { value, scopeArg } = fixtureFor(def);
      const key = storageKey(def, scopeArg);

      writePreference(def, value, scopeArg);
      vi.advanceTimersByTime(PREFERENCE_PATCH_DEBOUNCE_MS * 10);

      expect(sessionStorage.getItem(key)).toBe(def.codec.serialize(value));
      expect(localStorage.length).toBe(0);
      expect(requestedUrls()).toEqual([]);
      expect(globals.__PAVILIO_PREFS__).toEqual(BOOT_DOC);

      clearPreference(def, scopeArg);
      vi.advanceTimersByTime(PREFERENCE_PATCH_DEBOUNCE_MS * 10);

      expect(sessionStorage.length).toBe(0);
      expect(localStorage.length).toBe(0);
      expect(requestedUrls()).toEqual([]);
      expect(globals.__PAVILIO_PREFS__).toEqual(BOOT_DOC);
    }
  });

  it("the values that name a live session issue no PATCH, whatever their flag says", () => {
    // The two loops above trust `portable` to say which tier a declaration is
    // on, so flipping a flag merely moves a declaration from one loop to the
    // other and both stay green — the registry's own `portable.length` count
    // is what catches that, and `declarations.test.ts` pins the tier of every
    // key against a hand-transcribed copy of the portability table.
    //
    // This is the behavioural backstop for the values the whole change exists
    // to protect. They are named by KEY, not read off `portable`, so a flag
    // flipped on any of them fails here with the real symptom — a session id
    // on the wire to a file that gets committed.
    //
    // ⚠ A HAND LIST, AND NOTHING FORCES IT TO GROW. A session-bearing
    // declaration added later is caught by no assertion that asks "does this
    // name a session?" — it simply is not in this array. The counterweight is
    // a matching banner at the top of `declarations.ts`'s table, where the
    // author of that declaration is actually looking, telling them to add the
    // key here. Deriving the list from a `sessionBearing: true` marker on the
    // declaration was considered and rejected: a forgotten marker drops a key
    // out of this guard SILENTLY, where a stale hand list fails loudly on the
    // `found` assertion below the moment a key is renamed or removed — and a
    // derived list would read off the declaration, which is the one thing
    // this test deliberately does not do.
    const SESSION_NAMING = [
      "terminal.focus",
      "terminal.order",
      "terminal.grid",
      "terminal.minimised",
      "speech.armedCell",
      "speech.modes",
      "nav.lastPath",
      "nav.lastFile",
      "nav.lastReposQuery",
    ];

    const found = ALL_PREFERENCES.filter((def) => SESSION_NAMING.includes(def.key));
    // Not a floor: every named key must still be a declaration, or this list
    // has gone stale and is guarding nothing.
    expect(found.map((def) => def.key).sort()).toEqual([...SESSION_NAMING].sort());

    const leaked: string[] = [];
    for (const def of found) {
      resetWorld();
      const { value, scopeArg } = fixtureFor(def);
      writePreference(def, value, scopeArg);
      vi.advanceTimersByTime(PREFERENCE_PATCH_DEBOUNCE_MS * 10);

      const urls = requestedUrls();
      const docKeys = Object.keys(globals.__PAVILIO_PREFS__ ?? {}).filter((k) => k !== "version");
      if (urls.length > 0 || docKeys.length > 0) {
        leaked.push(`${def.key} → ${JSON.stringify({ urls, docKeys })}`);
      }
    }

    expect(leaked).toEqual([]);
  });
});

describe("the type system refuses a declaration with no portability decision", () => {
  /**
   * A COMPILE-TIME assertion, pinned here so it cannot quietly lapse.
   *
   * `@ts-expect-error` is checked by `tsc --noEmit` (vitest strips types and
   * never sees it), and it fails when the error STOPS occurring. So loosening
   * `PreferenceDef` — dropping `portable` to optional, or collapsing the
   * two-arm union that makes `portable: true` forbid `browserStore` — breaks
   * the typecheck on these lines rather than silently widening what the
   * registry will accept.
   */
  it("rejects a missing `portable`, and `browserStore` on the portable arm", () => {
    // @ts-expect-error `portable` is required: a declaration with no portability decision.
    const noDecision = definePreference({
      key: "guard.noPortableField",
      scope: "global",
      default: false,
      codec: bool,
    });

    const portableWithBrowserStore = definePreference({
      key: "guard.portableWithBrowserStore",
      scope: "global",
      default: false,
      codec: bool,
      portable: true,
      // @ts-expect-error the portable arm declares `browserStore?: never`.
      browserStore: "session",
    });

    // The runtime half: whatever the compiler allows, every SHIPPED
    // declaration carries a real boolean decision.
    expect(ALL_PREFERENCES.filter((def) => typeof def.portable !== "boolean")).toEqual([]);
    expect([noDecision.key, portableWithBrowserStore.key]).toHaveLength(2);
  });
});
