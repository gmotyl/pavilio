import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { COMPUTED_SPECIFIER, specifiersOf } from "../../test-support/importSpecifiers";

/**
 * `shared/` is compiled by both the browser and the panel server, so it may
 * depend on neither and on nothing that only runs in one of them. A production
 * file under `shared/` may import a sibling under `shared/` and the `zod`
 * package (or a `zod/…` subpath); every other specifier is a violation:
 * anything relative or absolute that resolves outside `shared/` (`src/`,
 * `server/`, …), node built-ins (`fs`, `node:path`) and every other package.
 * `import type` counts the same as a value import, and a specifier computed at
 * runtime (reported by the reader as `<computed>`, including every template
 * with a substitution) is a violation, since the scan cannot tell where it
 * leads. Files in `__tests__/` or named `*.test.*`
 * are exempt.
 */
const SHARED = join(dirname(fileURLToPath(import.meta.url)), "..");
const PANEL = join(SHARED, "..");

function isUnderShared(path: string): boolean {
  const rel = relative(SHARED, path);
  return !rel.startsWith("..") && !isAbsolute(rel);
}

function isAllowed(file: string, specifier: string): boolean {
  if (specifier.startsWith(".")) return isUnderShared(resolve(dirname(file), specifier));
  if (isAbsolute(specifier)) return isUnderShared(specifier);
  return specifier === "zod" || specifier.startsWith("zod/");
}

/** The specifiers in `source` (a file at `file`) that a `shared/` file may not import. */
function violations(file: string, source: string): string[] {
  return specifiersOf(file, source, { templates: "computed" }).filter((specifier) => !isAllowed(file, specifier));
}

function productionFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "__tests__" ? [] : productionFiles(path);
    if (!/\.tsx?$/.test(entry.name) || /\.test\.tsx?$/.test(entry.name)) return [];
    return [path];
  });
}

/** `file → specifier` for every violation in the real `shared/` tree. */
function offenders(): string[] {
  expect(existsSync(SHARED)).toBe(true);
  const files = productionFiles(SHARED);
  // A walk that matched nothing would make this a test that can only pass.
  expect(files.map((file) => relative(SHARED, file).split("\\").join("/"))).toContain(
    "projects/slug.ts",
  );
  return files.flatMap((file) =>
    violations(file, readFileSync(file, "utf8")).map(
      (specifier) => `${relative(PANEL, file).split("\\").join("/")} → ${specifier}`,
    ),
  );
}

const fake = join(SHARED, "api", "fake.ts");

describe("shared/ import direction", () => {
  it("shared: a server import fails the guard", () => {
    const source = [
      'import { a } from "../../server/lib/projects/kind";',
      'export { b } from "../../server/routes/git";',
      'const c = await import("../../server/lib/c");',
    ].join("\n");

    expect(violations(fake, source).sort()).toEqual(
      [
        "../../server/lib/c",
        "../../server/lib/projects/kind",
        "../../server/routes/git",
      ].sort(),
    );
  });

  it("shared: a src type-import fails the guard", () => {
    const source = [
      'import type { A } from "../../src/lib/a";',
      'type B = import("../../src/b").B;',
    ].join("\n");

    expect(violations(fake, source).sort()).toEqual(["../../src/b", "../../src/lib/a"].sort());
  });

  it("shared: a node built-in fails the guard", () => {
    const source = [
      'import { readFileSync } from "fs";',
      'import { join } from "node:path";',
      'import type { Server } from "node:http";',
    ].join("\n");

    expect(violations(fake, source).sort()).toEqual(["fs", "node:http", "node:path"].sort());
  });

  it("shared: a third-party package other than zod fails the guard", () => {
    const source = [
      'import { useState } from "react";',
      'import express from "express";',
      'import { z } from "zodiac";',
      'import type { X } from "@types/zod";',
    ].join("\n");

    expect(violations(fake, source).sort()).toEqual(
      ["@types/zod", "express", "react", "zodiac"].sort(),
    );
  });

  it("shared: a computed import fails the guard", () => {
    const source = [
      'const where = "../../server/lib/c";',
      "const a = await import(where);",
      "const b = require(where);",
      "const c = await import(`${where}/d`);",
    ].join("\n");

    expect(violations(fake, source)).toEqual([
      COMPUTED_SPECIFIER,
      COMPUTED_SPECIFIER,
      COMPUTED_SPECIFIER,
    ]);
  });

  it("shared: an interpolated template import fails the guard", () => {
    // A static prefix that resolves inside shared/ says nothing about where the
    // substitution leads (`./${x}` may be `../../server/...`).
    const source = [
      'const x = "../../server/lib/c";',
      "const a = await import(`./${x}`);",
      "const b = require(`../shared/${x}`);",
    ].join("\n");

    expect(violations(fake, source)).toEqual([COMPUTED_SPECIFIER, COMPUTED_SPECIFIER]);
  });

  it("shared: a wrapped literal import is read through its wrappers", () => {
    // Parentheses, `as`, `satisfies`, `!`, `<T>` and the comma operator do not
    // change which string reaches import()/require(), so the literal is judged
    // by its path rather than rejected as computed.
    const allowed = [
      'const a = await import(("./sib"));',
      'const b = await import(("./sib" as string));',
      'const c = require(("./sib" satisfies string)!);',
      'const d = await import(<string>("./sib"));',
      'const e = await import((0, "./sib"));',
    ].join("\n");
    expect(violations(fake, allowed)).toEqual([]);

    const escaping = [
      "const f = await import((`../../server/lib/f`));",
      'const g = require((("../../server/lib/g" as string)));',
    ].join("\n");
    expect(violations(fake, escaping)).toEqual(["../../server/lib/f", "../../server/lib/g"]);
  });

  it("shared: zod and sibling imports pass", () => {
    const source = [
      'import { z } from "zod";',
      'import { z as z4 } from "zod/v4";',
      'import { slug } from "../slug";',
      'import type { Kind } from "./projects";',
      'export * from "./git";',
    ].join("\n");

    expect(violations(fake, source)).toEqual([]);
  });

  it("shared: the real tree is clean", () => {
    expect(offenders()).toEqual([]);
  });
});
