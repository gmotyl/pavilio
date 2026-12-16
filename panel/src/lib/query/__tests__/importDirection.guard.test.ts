import { readdirSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { specifiersOf } from "../../../../test-support/importSpecifiers";

/**
 * `src/lib/query/` is the generic cache layer that features build on, so the
 * dependency runs one way: a feature may import it, it never imports a
 * feature. Every production file under `src/lib/query/` (anything in
 * `__tests__/` or named `*.test.*` is exempt) is read for its specifiers
 * (`test-support/importSpecifiers`, `import type` included); a relative one
 * that resolves under `src/features/` is a violation.
 */
const QUERY = join(dirname(fileURLToPath(import.meta.url)), "..");
const FEATURES = join(QUERY, "..", "..", "features");

function isUnderFeatures(resolved: string): boolean {
  const rel = relative(FEATURES, resolved);
  return !rel.startsWith("..") && !isAbsolute(rel);
}

/** The specifiers in `source` (a file at `file`) that resolve under `src/features/`. */
function featureImports(file: string, source: string): string[] {
  return specifiersOf(file, source).filter(
    (specifier) => specifier.startsWith(".") && isUnderFeatures(resolve(dirname(file), specifier)),
  );
}

function productionFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "__tests__" ? [] : productionFiles(path);
    if (!/\.tsx?$/.test(entry.name) || /\.test\.tsx?$/.test(entry.name)) return [];
    return [path];
  });
}

describe("lib/query → features import direction", () => {
  it("query: a feature import fails the guard", () => {
    const file = join(QUERY, "fake.ts");
    const source = [
      'import { a } from "../../features/projects/a";',
      'import type { B } from "../../features/todo/b";',
      'const c = await import("../../features/c");',
      'import { d } from "./queryClient";',
      'import { e } from "../api/todo";',
      'import { useMutation } from "@tanstack/react-query";',
    ].join("\n");

    expect(featureImports(file, source).sort()).toEqual(
      ["../../features/c", "../../features/projects/a", "../../features/todo/b"].sort(),
    );
  });

  it("query: no production file imports src/features", () => {
    const files = productionFiles(QUERY);
    // A walk that matched nothing would make this a test that can only pass.
    expect(files.map((file) => relative(QUERY, file))).toContain("useOptimisticMutation.ts");

    const found = files.flatMap((file) =>
      featureImports(file, readFileSync(file, "utf8")).map(
        (specifier) => `${relative(QUERY, file).split("\\").join("/")} → ${specifier}`,
      ),
    );
    expect(found).toEqual([]);
  });
});
