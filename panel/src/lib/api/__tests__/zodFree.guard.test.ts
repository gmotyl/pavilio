import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, extname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { COMPUTED_SPECIFIER, specifiersOf } from "../../../../test-support/importSpecifiers";

/**
 * zod stays out of the browser bundle: no production file under `src/` reaches it by value,
 * directly or through the relative modules it loads. The contract files in `shared/api/` hold the
 * server's request schemas, so a client file may take only types from one that imports zod; a
 * constant both sides need lives in a file that does not (`shared/api/todo-labels.ts`).
 *
 * Static imports, re-exports, `require()` and dynamic `import()` count, the last since its chunk
 * still ships. An import whose every name is marked `type` does not. A relative or computed one the
 * walk cannot follow to a source file is reported, since it could hide a way to zod.
 *
 * Not covered: `import.meta.glob(...)` and `new Worker(new URL(..., import.meta.url))` load modules
 * too, but the guard does not see them. Packages are not walked into.
 */
const PANEL = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");
const SRC = join(PANEL, "src");

/** Files that hold no code, so nothing is reached through them. */
const ASSET = /\.(css|svg|json)$/;
const SOURCE_SUFFIXES = ["", ".ts", ".tsx", ".js", ".jsx", "/index.ts", "/index.tsx"];

/**
 * Files allowed an `import()` of a specifier computed at runtime. `test-setup.ts` is Vitest's setup
 * file, never bundled.
 */
const COMPUTED_ALLOWED = ["src/test-setup.ts"];

/** The text of the file at an absolute path, or undefined when there is no such file. */
type ReadSource = (path: string) => string | undefined;

const readDisk: ReadSource = (path) =>
  statSync(path, { throwIfNoEntry: false })?.isFile() ? readFileSync(path, "utf8") : undefined;

/** `file` relative to panel/, with forward slashes. */
const rel = (file: string) => relative(PANEL, file).split("\\").join("/");

/** The source file the relative `path` of an import in `file` names; a `.js` suffix may stand for a `.ts` file. */
function resolveSource(file: string, path: string, read: ReadSource): string | undefined {
  const target = resolve(dirname(file), path);
  const bases = [target, target.replace(/\.jsx?$/, "")];
  return bases
    .flatMap((base) => SOURCE_SUFFIXES.map((suffix) => base + suffix))
    .find((candidate) => /\.[jt]sx?$/.test(candidate) && read(candidate) !== undefined);
}

/** Text that may start a specifier: `from`, `import` or `require` before a string, a call or a comment. */
const LOADING = /\bfrom\s*["'/]|\bimport\s*["'(/]|\brequire\b|\\u/g;
/** A whole `from "…"` or `import "…"`, the only loading text of a file with static imports alone. */
const STATIC = /\b(?:from|import)\s*(?:"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*')/y;

/**
 * `source` up to its last static specifier, since parsing every file body in src/ is slow. A file
 * where any other text may load a module (`import(`, `require`, a comment before the specifier, an
 * escaped name) is returned whole. A match in a comment or a string only makes the result longer.
 */
function importSection(source: string): string {
  let end = 0;
  for (const { index } of source.matchAll(LOADING)) {
    STATIC.lastIndex = index;
    if (!STATIC.test(source)) return source;
    end = STATIC.lastIndex;
  }
  return source.slice(0, end);
}

/** Walks the value imports from `roots`: what was visited, each root's way to zod, and what could not be followed. */
function walk(roots: readonly string[], read: ReadSource) {
  /** Each visited file's importers. */
  const importers = new Map<string, string[]>(roots.map((root) => [root, []]));
  /** The way to zod from each file that has one. */
  const ways = new Map<string, string[]>();
  const unresolved: string[] = [];

  // A Map's iteration also covers the entries added during it.
  for (const file of importers.keys()) {
    const source = importSection(read(file) ?? "");
    for (const specifier of specifiersOf(file, source, { templates: "computed", typeOnly: "skip-named" })) {
      const [path = "", query] = specifier.split("?");
      if (/^zod(\/|$)/.test(path)) ways.set(file, [rel(file), specifier]);
      if (specifier !== COMPUTED_SPECIFIER && !path.startsWith(".")) continue;
      // `?raw` is the file's text, not the module.
      if (query === "raw" || ASSET.test(extname(path))) continue;
      const target = specifier === COMPUTED_SPECIFIER ? undefined : resolveSource(file, path, read);
      if (target === undefined) unresolved.push(`${rel(file)} → ${specifier}`);
      else importers.set(target, [...(importers.get(target) ?? []), file]);
    }
  }

  // Back from the files that import zod, breadth first, so each way is a shortest one and a cycle ends.
  for (const [file, way] of ways) {
    for (const importer of importers.get(file) ?? []) {
      if (!ways.has(importer)) ways.set(importer, [rel(importer), ...way]);
    }
  }

  return {
    visited: [...importers.keys()].map(rel),
    offenders: roots.flatMap((root) => ways.get(root)?.join(" → ") ?? []),
    unresolved,
  };
}

/** Walks in-memory `files`, keyed by their path under panel/, from `src/client.ts`. */
function walkFiles(files: Record<string, string>) {
  return walk([join(SRC, "client.ts")], (path) => files[rel(path)]);
}

const CONTRACT = {
  "shared/api/thing.ts":
    'import { z } from "zod";\nexport const LABEL = "x";\nexport const body = z.object({});\nexport type Body = z.infer<typeof body>;',
};

/** What the walk says of a client file holding `source`, next to a contract file that imports zod. */
const offendersOf = (source: string) => walkFiles({ ...CONTRACT, "src/client.ts": source }).offenders;

function productionFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "__tests__" ? [] : productionFiles(path);
    if (!/\.tsx?$/.test(entry.name) || /\.test\.tsx?$/.test(entry.name)) return [];
    return [path];
  });
}

describe("client code never reaches zod by value", () => {
  it("a value from a file that imports zod fails, naming the way there", () => {
    for (const loading of [
      'import { LABEL } from "../shared/api/thing";',
      'import { LABEL } from "../shared/api/thing.js";',
      'import { LABEL } from "../shared/api/thing.ts?inline";',
      'import * as thing from "../shared/api/thing";',
      'import "../shared/api/thing";',
      'import {} from "../shared/api/thing";',
      'export { LABEL } from "../shared/api/thing";',
      'export * from "../shared/api/thing";',
      'const thing = await import("../shared/api/thing");',
    ]) {
      expect(offendersOf(loading), loading).toEqual(["src/client.ts → shared/api/thing.ts → zod"]);
    }
    expect(offendersOf('import { z } from "zod";')).toEqual(["src/client.ts → zod"]);
    expect(offendersOf('import { z } from "zod/mini";')).toEqual(["src/client.ts → zod/mini"]);
    expect(offendersOf('import text from "../shared/api/thing.ts?raw";')).toEqual([]);
    expect(offendersOf('import { x } from "zodiac";')).toEqual([]);
  });

  it("a value through another module fails", () => {
    const { offenders } = walkFiles({
      ...CONTRACT,
      "src/client.ts": 'import { a } from "./feature";',
      // The two modules import each other, so the walk has to end on a cycle.
      "src/feature/index.tsx": 'import { b } from "../b";\nexport const a = b;',
      "src/b.ts": 'import { a } from "./feature";\nexport { LABEL as b } from "../shared/api/thing.js";',
    });
    expect(offenders).toEqual([
      "src/client.ts → src/feature/index.tsx → src/b.ts → shared/api/thing.ts → zod",
    ]);

    // A module the walk cannot follow is reported, not taken for one that is free of zod.
    const { unresolved } = walkFiles({
      "src/client.ts":
        'import "./client.css";\nimport "./missing";\nimport "./data.config";\nawait import(`./pages/${name}.ts`);',
    });
    expect(unresolved).toEqual([
      "src/client.ts → ./missing",
      "src/client.ts → ./data.config",
      `src/client.ts → ${COMPUTED_SPECIFIER}`,
    ]);
  });

  it("type-only imports and re-exports pass", () => {
    for (const harmless of [
      'import type { Body } from "../shared/api/thing";',
      'import type * as thing from "../shared/api/thing";',
      'import { type Body } from "../shared/api/thing";',
      'export type { Body } from "../shared/api/thing";',
      'export type * from "../shared/api/thing";',
      'export { type Body } from "../shared/api/thing";',
      'type Thing = typeof import("../shared/api/thing");',
    ]) {
      expect(offendersOf(harmless), harmless).toEqual([]);
    }
  });

  it("an import mixing a type and a value fails", () => {
    for (const mixed of [
      'import { type Body, LABEL } from "../shared/api/thing";',
      'import thing, { type Body } from "../shared/api/thing";',
      'export { type Body, LABEL } from "../shared/api/thing";',
    ]) {
      expect(offendersOf(mixed), mixed).toEqual(["src/client.ts → shared/api/thing.ts → zod"]);
    }
  });

  it("no production client file reaches zod", () => {
    const { visited, offenders, unresolved } = walk(productionFiles(SRC), readDisk);
    // A walk that never left src/ would make this a test that can only pass.
    expect(visited.filter((file) => file.startsWith("shared/"))).not.toEqual([]);
    expect(offenders).toEqual([]);
    expect(unresolved).toEqual(COMPUTED_ALLOWED.map((file) => `${file} → ${COMPUTED_SPECIFIER}`));
  });
});
