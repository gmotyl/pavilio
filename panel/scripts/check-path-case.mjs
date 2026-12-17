#!/usr/bin/env node
/**
 * Fails when two tracked paths would collide on a case-insensitive filesystem (macOS, Windows).
 *
 * Two kinds of collision:
 * - path: the same path or directory spelled in two casings (`Foo/a.ts` and `foo/b.ts`).
 * - module: two files in one directory whose extensionless import specifier differs only by case
 *   (`todoColumns.ts` and `TodoColumns.tsx`). `import "./TodoColumns"` then resolves to whichever
 *   file the resolver tries first, so the build breaks on macOS while Linux CI stays green.
 *
 *   node scripts/check-path-case.mjs     (part of `pnpm lint`; scans `git ls-files` under cwd)
 */

import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** Extensions a bundler or Node resolves from an extensionless specifier. Longest first. */
const MODULE_EXTENSIONS = [".d.ts", ".tsx", ".ts", ".jsx", ".mjs", ".cjs", ".mts", ".cts", ".js", ".json"];

function moduleSpecifier(path) {
  const ext = MODULE_EXTENSIONS.find((e) => path.endsWith(e));
  return ext ? path.slice(0, -ext.length) : null;
}

/** Every directory prefix of `path` plus the path itself. */
function prefixes(path) {
  const parts = path.split("/");
  return parts.map((_, i) => parts.slice(0, i + 1).join("/"));
}

/** Groups of spellings that are equal ignoring case but not equal as written. */
function caseGroups(values) {
  const byLower = new Map();
  for (const value of values) {
    const key = value.toLowerCase();
    if (!byLower.has(key)) byLower.set(key, new Set());
    byLower.get(key).add(value);
  }
  return [...byLower.values()].filter((set) => set.size > 1).map((set) => [...set].sort());
}

/**
 * The case collisions among `paths` (forward-slash, repo-relative).
 * @returns {{ kind: "path" | "module", names: string[] }[]}
 */
export function findCaseCollisions(paths) {
  // Shallowest first, so a colliding directory hides the collisions of everything beneath it.
  const reported = new Set();
  const pathGroups = [];
  for (const names of caseGroups(new Set(paths.flatMap(prefixes))).sort(
    (a, b) => a[0].split("/").length - b[0].split("/").length,
  )) {
    if (names.every((n) => prefixes(n).slice(0, -1).some((p) => reported.has(p)))) continue;
    pathGroups.push(names);
    for (const n of names) reported.add(n);
  }

  const specifiers = new Map();
  for (const path of paths) {
    const spec = moduleSpecifier(path);
    if (spec === null) continue;
    if (!specifiers.has(spec)) specifiers.set(spec, []);
    specifiers.get(spec).push(path);
  }
  // A path collision already covers specifiers that differ only in a colliding directory.
  const moduleGroups = caseGroups(specifiers.keys())
    .map((specs) => specs.flatMap((s) => specifiers.get(s)).sort())
    .filter((files) => !files.every((f) => prefixes(f).some((p) => reported.has(p))));

  return [
    ...pathGroups.map((names) => ({ kind: "path", names })),
    ...moduleGroups.map((names) => ({ kind: "module", names })),
  ];
}

function main() {
  const out = execFileSync("git", ["ls-files", "-z"], { encoding: "utf8" });
  const collisions = findCaseCollisions(out.split("\0").filter(Boolean));
  if (collisions.length === 0) return;
  console.error("check-path-case: paths that collide on a case-insensitive filesystem:");
  for (const { kind, names } of collisions) console.error(`  [${kind}] ${names.join("  <->  ")}`);
  console.error("Rename one side so the names differ by more than letter case.");
  process.exit(1);
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  main();
}
