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
 * - one entry: only the store loads the machine. Anyone may name its types;
 * - coverage: every event the machine handles has its own
 *   `describe("event: <type>")` in a `speechHost*.test.ts` beside this file.
 *
 * Each check names what it found missing or out of place.
 */
const TESTS = dirname(fileURLToPath(import.meta.url));
const SPEECH = join(TESTS, "..");
const SRC = join(SPEECH, "..", "..");
const STORE = "features/speech/speechHostStore.ts";
const REGION = "features/speech/speechHostRun.ts";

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
 * Whether `source` loads the machine. Matched by module name, not by resolved
 * path, so an alias or a loader query does not hide it.
 */
function loadsMachine(file: string, source: string): boolean {
  return specifiersOf(file, source, { typeOnly: "skip" }).some((specifier) =>
    /(^|\/)speechHostMachine(\.[jt]sx?)?(\?.*)?$/.test(specifier),
  );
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
    for (const loads of [
      'import { step } from "./speechHostMachine";',
      'import { type Facts } from "./speechHostMachine";',
      'import "./speechHostMachine";',
      'export { step } from "../speech/speechHostMachine.ts";',
      'export * from "@/features/speech/speechHostMachine";',
      'const m = await import("./speechHostMachine");',
      'const m = require("./speechHostMachine");',
      'import m = require("./speechHostMachine");',
    ]) {
      expect(loadsMachine("probe.ts", loads), loads).toBe(true);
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

    const files = productionFiles(SRC);
    // A walk that missed the feature would make this a test that can only pass.
    expect(files.map(rel)).toEqual(expect.arrayContaining([STORE, REGION]));
    const importers = files.filter((file) => loadsMachine(file, readFileSync(file, "utf8"))).map(rel);
    expect(importers.filter((file) => file !== STORE)).toEqual([]);
    // The store is the entry; without it the check above says nothing.
    expect(importers).toContain(STORE);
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
