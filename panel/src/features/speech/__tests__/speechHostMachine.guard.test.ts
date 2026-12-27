import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { specifiersOf } from "../../../../test-support/importSpecifiers";
import { EVENT_TYPES } from "../speechHostMachine";

/**
 * The drift gate's guards for the speech-host machine (the purity gate is the
 * ESLint block in `eslint.config.js`):
 *
 * - one entry: only the store loads the machine, only the machine and its
 *   regions load a region, and the store's runtime exports are frozen, so `step` and
 *   the handlers reach nobody else. Anyone may name their types;
 * - coverage: every event the machine handles has its own
 *   `describe("event: <type>")` in a `speechHost*.test.ts` beside this file.
 *
 * Each check names what it found missing or out of place.
 */
const TESTS = dirname(fileURLToPath(import.meta.url));
const SPEECH = join(TESTS, "..");
const SRC = join(SPEECH, "..", "..");
const STORE = "features/speech/speechHostStore.ts";
/** The files holding event handlers. */
const REGIONS = ["speechHostRun", "speechHostSynthesis", "speechHostAutoplay"];
/**
 * The files that may load a region. The two queue files are the machine's own
 * too, but the hook and the channel load them: one that re-exported a handler
 * would hand it to anyone.
 */
const REGION_IMPORTERS = ["speechHostMachine", ...REGIONS].map(
  (name) => `features/speech/${name}.ts`,
);
/** The store's runtime exports. A new one is a deliberate edit here; `step` is never one. */
const STORE_EXPORTS = ["createSpeechHostStore"];

function productionFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "__tests__" ? [] : productionFiles(path);
    if (!/\.tsx?$/.test(entry.name) || /\.test\.tsx?$/.test(entry.name)) return [];
    return [path];
  });
}

/** `file` relative to src/, with forward slashes. */
const rel = (file: string) => relative(SRC, file).split("\\").join("/");

/**
 * Whether `source` loads one of `modules`. Matched by module name, not by
 * resolved path, so an alias or a loader query does not hide it. Parsing all of
 * src/ is slow, so a file is parsed only when it spells a name out or has a
 * backslash: a specifier can hide a name from a text search only by an escape.
 */
function loads(modules: readonly string[], file: string, source: string): boolean {
  if (!source.includes("\\") && !modules.some((name) => source.includes(name))) return false;
  const named = new RegExp(`(^|/)(${modules.join("|")})(\\.[jt]sx?)?(\\?.*)?$`);
  return specifiersOf(file, source, { typeOnly: "skip" }).some((specifier) => named.test(specifier));
}

const loadsMachine = (file: string, source: string) => loads(["speechHostMachine"], file, source);

/** The production files under src/ that load one of `modules`. */
function importersOf(modules: readonly string[]): string[] {
  const files = productionFiles(SRC);
  // A walk that missed the feature would make its check a test that can only pass.
  expect(files.map(rel)).toEqual(expect.arrayContaining([STORE, "features/speech/speechHostRun.ts"]));
  return files.filter((file) => loads(modules, file, readFileSync(file, "utf8"))).map(rel);
}

/** The literal first argument of every `describe(...)` call in `source`; a skipped one does not count. */
function describeNames(file: string, source: string): string[] {
  const names: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "describe") {
      const [first] = node.arguments;
      if (first && ts.isStringLiteralLike(first)) names.push(first.text);
    }
    node.forEachChild(visit);
  };
  visit(ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true));
  return names;
}

describe("speech-host machine drift gate", () => {
  it("only the store imports the speech-host machine", () => {
    // The detector first: what loads the module, and what only names its types.
    for (const loading of [
      'import { step } from "./speechHostMachine";',
      'import { type Facts } from "./speechHostMachine";',
      'import "./speechHostMachine";',
      'export { step } from "../speech/speechHostMachine.ts";',
      'export * from "@/features/speech/speechHostMachine";',
      'const m = await import("./speechHostMachine");',
      'const m = require("./speechHostMachine");',
      'import m = require("./speechHostMachine");',
      'import { step } from "./speechHost\\u004dachine";',
    ]) {
      expect(loadsMachine("probe.ts", loading), loading).toBe(true);
    }
    for (const harmless of [
      'import type { Facts } from "./speechHostMachine";',
      'export type { Facts } from "./speechHostMachine";',
      'export type * from "./speechHostMachine";',
      'import type m = require("./speechHostMachine");',
      'type M = typeof import("./speechHostMachine");',
      'import { x } from "./speechHostMachinery";',
      '// import { step } from "./speechHostMachine";',
    ]) {
      expect(loadsMachine("probe.ts", harmless), harmless).toBe(false);
    }

    const importers = importersOf(["speechHostMachine"]);
    expect(importers.filter((file) => file !== STORE)).toEqual([]);
    // The store is the entry; without it the check above says nothing.
    expect(importers).toContain(STORE);
  });

  it("only the machine and its regions import a region", () => {
    const importers = importersOf(REGIONS);
    expect(importers.filter((file) => !REGION_IMPORTERS.includes(file))).toEqual([]);
    expect(importers).toContain("features/speech/speechHostMachine.ts");
  });

  it("the store's export list is frozen", async () => {
    expect(Object.keys(await import("../speechHostStore")).sort(), STORE).toEqual(STORE_EXPORTS);
  });

  it("every speech-host event has its own describe", () => {
    const suites = readdirSync(TESTS).filter((name) => /^speechHost.*\.test\.ts$/.test(name));
    expect(suites).toContain("speechHostRun.test.ts");
    expect(EVENT_TYPES.length).toBeGreaterThan(0);

    const described = new Set(suites.flatMap((name) => describeNames(name, readFileSync(join(TESTS, name), "utf8"))));
    const missing = EVENT_TYPES.filter((type) => !described.has(`event: ${type}`));
    expect(missing.map((type) => `describe("event: ${type}")`)).toEqual([]);
  });
});
