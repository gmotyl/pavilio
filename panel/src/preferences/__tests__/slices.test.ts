import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  _resetPreferencesForTests,
  flushPreferences,
  loadPreferences,
  patchPreferences,
} from "../../../server/lib/preferences-store";
import * as declarations from "../declarations";
import { ALL_PREFERENCES, preferences } from "../declarations";
import { PREFERENCE_PATCH_DEBOUNCE_MS, writePreference } from "../store";
import { storageKey, type PreferenceDef } from "../types";

// Identity keys (`project.color@<p>`, `project.mark@<p>`) are routed by the
// server store to `<projectsDir>/<p>/identity.json` and kept out of the machine
// file. Neutralised here so the test never touches a real projects dir and so
// those two declarations' defaults land in the golden like every other one.
vi.mock("../../../server/lib/project-identity", () => ({
  identityKey: (field: string, project: string) => `project.${field}@${project}`,
  isIdentityKey: () => false,
  parseIdentityKey: () => undefined,
  readAllIdentities: () => ({}),
  writeIdentity: () => "ok",
}));

const PREFERENCES_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const GOLDEN = join(PREFERENCES_DIR, "__tests__", "fixtures", "preferences-defaults.golden.json");

/** Fixed scope arguments, so scoped keys are stable across machines. */
const PROJECT_SCOPE = "golden-project";
const REPO_SCOPE = "/golden/repo";

/**
 * Declarations whose default is `null` and therefore never appear in the
 * rendered document (see `renderDefaultsDocument`). Transcribed by hand from
 * main before the split, so a declaration lost in the move cannot hide here.
 */
const NULL_DEFAULT_KEYS = [
  "nav.lastFile",
  "nav.lastPath",
  "nav.lastReposQuery",
  "speech.armedCell",
  "speech.modes",
  "terminal.focus",
];

type Slices = Readonly<Record<string, Readonly<Record<string, PreferenceDef<unknown>>>>>;

/**
 * Read through the namespace rather than a named import: the export only
 * arrives with the split, and until then each slice test must fail on its own
 * assertion instead of crashing the whole file (and the golden test with it).
 */
function preferenceSlices(): Slices | undefined {
  return (declarations as unknown as { PREFERENCE_SLICES?: Slices }).PREFERENCE_SLICES;
}

function scopeArg(def: PreferenceDef<unknown>): string | undefined {
  if (def.scope === "project") return PROJECT_SCOPE;
  if (def.scope === "repo") return REPO_SCOPE;
  return undefined;
}

/**
 * The preferences file the panel would write if every declaration held its
 * default, produced by the real path end to end: the client store's
 * `writePreference` → its batched PATCH body → the server store's
 * `patchPreferences` → `flushPreferences` onto disk.
 *
 * A non-portable declaration never reaches the file in the product; it is
 * written here as a portable copy so its key, scope and default-through-codec
 * are pinned by the golden too. A `null` default cannot be: `null` is the
 * server store's delete verb, so those keys are absent from the document and
 * pinned separately by `NULL_DEFAULT_KEYS`.
 */
async function renderDefaultsDocument(): Promise<string> {
  const g = globalThis as { __PAVILIO_PREFS__?: Record<string, unknown> };
  const previousDoc = g.__PAVILIO_PREFS__;
  const bodies: Record<string, unknown>[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: unknown, init?: { body?: string }) => {
      bodies.push(JSON.parse(init?.body ?? "{}") as Record<string, unknown>);
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    }),
  );
  const dir = mkdtempSync(join(tmpdir(), "pavilio-prefs-golden-"));
  try {
    g.__PAVILIO_PREFS__ = { version: 1 };
    vi.useFakeTimers();
    for (const def of ALL_PREFERENCES) {
      const asPortable = { ...def, portable: true, browserStore: undefined } as PreferenceDef<unknown>;
      writePreference(asPortable, def.default, scopeArg(def));
    }
    vi.advanceTimersByTime(PREFERENCE_PATCH_DEBOUNCE_MS);
    vi.useRealTimers();
    expect(bodies).toHaveLength(1);

    const file = join(dir, "machine.json");
    _resetPreferencesForTests();
    loadPreferences(file);
    patchPreferences(bodies[0]);
    await flushPreferences();
    return readFileSync(file, "utf8");
  } finally {
    vi.useRealTimers();
    _resetPreferencesForTests();
    g.__PAVILIO_PREFS__ = previousDoc;
    rmSync(dir, { recursive: true, force: true });
  }
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("preference slices", () => {
  it("preferences document with every default matches the pre-split golden", async () => {
    const rendered = await renderDefaultsDocument();
    expect(rendered).toBe(readFileSync(GOLDEN, "utf8"));

    const inDocument = new Set(Object.keys(JSON.parse(rendered) as Record<string, unknown>));
    const absent = ALL_PREFERENCES.filter((def) => !inDocument.has(storageKey(def, scopeArg(def))));
    expect(absent.map((def) => def.key).sort()).toEqual(NULL_DEFAULT_KEYS);
    expect(absent.every((def) => def.default === null)).toBe(true);
  });

  it("every *.preferences.ts file is registered in PREFERENCE_SLICES", () => {
    const slices = preferenceSlices();
    expect(slices).toBeDefined();
    const onDisk = readdirSync(PREFERENCES_DIR)
      .filter((name) => name.endsWith(".preferences.ts"))
      .map((name) => name.slice(0, -".preferences.ts".length))
      .sort();
    expect(onDisk.length).toBeGreaterThan(0);
    expect(Object.keys(slices ?? {}).sort()).toEqual(onDisk);
  });

  it("every declaration lives in the slice its key prefix names", () => {
    const slices = preferenceSlices();
    expect(slices).toBeDefined();
    const misplaced: string[] = [];
    for (const [prefix, slice] of Object.entries(slices ?? {})) {
      for (const [name, def] of Object.entries(slice)) {
        if (def.key !== prefix && !def.key.startsWith(`${prefix}.`)) {
          misplaced.push(`${prefix}: ${name} (${def.key})`);
        }
      }
    }
    expect(misplaced).toEqual([]);
  });

  it("no two slices declare the same property name", () => {
    const slices = preferenceSlices();
    expect(slices).toBeDefined();
    const owners = new Map<string, string[]>();
    let total = 0;
    for (const [prefix, slice] of Object.entries(slices ?? {})) {
      for (const name of Object.keys(slice)) {
        total += 1;
        owners.set(name, [...(owners.get(name) ?? []), prefix]);
      }
    }
    const duplicated = [...owners].filter(([, by]) => by.length > 1).map(([name, by]) => `${name}: ${by.join(", ")}`);
    expect(duplicated).toEqual([]);
    expect(total).toBe(Object.keys(preferences).length);
  });
});
