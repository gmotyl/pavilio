#!/usr/bin/env node
/*
 * Decides what the `Test` workflow runs: the full lane, or the docs-only lane
 * for a pull request that touches nothing but docs and skills. The `tests` job
 * takes its matrix from here.
 *
 *   git -c core.quotePath=false diff --name-only --no-renames HEAD^1 HEAD | node lane.mjs <event>
 *
 * prints `docs_only=` and `matrix=` lines for $GITHUB_OUTPUT. It runs before
 * any install, so built-in modules only.
 */
import { readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const BROWSER_SHARDS = 3;

// Markdown inside panel/ is not docs: it ships with the panel's code and tests.
function isDocsPath(path) {
  return (
    path.startsWith("skills/") ||
    path.startsWith("docs/") ||
    (path.endsWith(".md") && !path.startsWith("panel/"))
  );
}

function fullMatrix() {
  const browser = Array.from({ length: BROWSER_SHARDS }, (_, i) => ({
    project: "browser",
    shard: `${i + 1}/${BROWSER_SHARDS}`,
  }));
  return { include: [{ project: "node" }, { project: "layout" }, ...browser] };
}

/**
 * @param {string} event the GitHub event name
 * @param {string[]} paths changed paths, repo-relative, a rename listed as both sides
 * @returns {{ docsOnly: boolean, matrix: { include: Array<{ project: string, shard?: string }> } }}
 */
export function decideLane(event, paths) {
  // An empty list says nothing about the diff, so it gets the full lane.
  const docsOnly = event === "pull_request" && paths.length > 0 && paths.every(isDocsPath);
  return { docsOnly, matrix: docsOnly ? { include: [{ project: "node" }] } : fullMatrix() };
}

function main() {
  const paths = readFileSync(0, "utf8")
    .split("\n")
    .filter((line) => line.trim() !== "");
  const { docsOnly, matrix } = decideLane(process.argv[2], paths);
  console.log(`docs_only=${docsOnly}`);
  console.log(`matrix=${JSON.stringify(matrix)}`);
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  main();
}
