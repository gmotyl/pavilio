import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isHeavy, vitestArgs } from "../lib/heavy-run.mjs";

/**
 * Which of pavilio's test runs wait in the machine-wide queue. Pure decisions
 * over a small fixture tree; the queue itself is covered by test-queue.test.ts.
 */

let cwd: string;

beforeAll(() => {
  cwd = mkdtempSync(join(tmpdir(), "heavy-run-"));
  mkdirSync(join(cwd, "src"));
  writeFileSync(join(cwd, "src/a.test.ts"), "");
  writeFileSync(join(cwd, "vitest.config.ts"), "");
});

afterAll(() => {
  rmSync(cwd, { recursive: true, force: true });
});

describe("heavy runs", () => {
  it.each<[args: string[], heavy: boolean]>([
    [[], true],
    [["-t", "name"], true],
    [["--project", "node"], true],
    [["--project=node"], true],
    [["src/a.test.ts"], false],
    [["markIcon.runtime"], false],
    [["-t", "name", "src/a.test.ts"], false],
    [["--project=node", "a.test"], false],
    [["--bail", "1", "a.test"], false],
    [["-u", "src/a.test.ts"], false],
    [["--coverage", "word"], true],
    [["--coverage", "src/a.test.ts"], false],
    [["src"], true],
    [["src/a.test.ts", "src"], true],
    [["--coverage", "src", "src/a.test.ts"], true],
    [["--", "src/a.test.ts"], false],
    [["--"], true],
    [["--", "-t", "name"], true],
    // An existing file, but not one that names tests to run.
    [["--config", "vitest.config.ts"], true],
    [["--exclude", "src/a.test.ts"], true],
    // An existing file would have been a filter; a missing one is the option's value.
    [["-t", "missing.test.ts"], true],
    // Longer than a file name can be, which the file system reports as an error.
    [["-t", "x".repeat(300)], true],
    [["-t", `${"x".repeat(300)}.test.ts`, "src/a.test.ts"], false],
    // Watch mode never holds the queue.
    [["--watch"], false],
    [["-w"], false],
    [["--watch=true"], false],
    [["--watch", "a.test"], false],
    [["-w", "src"], false],
    [["--run", "--watch"], false],
    [["--", "--watch"], false],
    // Not watch mode for vitest.
    [["--watch=false"], true],
    [["--watch", "false"], true],
    [["--no-watch"], true],
    [["--watch", "--no-watch"], true],
    [["--run"], true],
    [["--watch=false", "src/a.test.ts"], false],
    // An empty filter matches every file.
    [[""], true],
  ])("decides heavy or named files: %j -> %s", (args, heavy) => {
    expect(isHeavy(args, cwd)).toBe(heavy);
  });

  // Vitest itself ignores both of these filters and runs the whole suite, which
  // would then happen outside the queue.
  it.each<[args: string[], passed: string[]]>([
    [["--", "src/a.test.ts"], ["src/a.test.ts"]],
    [["-u", "src/a.test.ts"], ["--update=all", "src/a.test.ts"]],
    [["--", "--update", "src/a.test.ts"], ["--update=all", "src/a.test.ts"]],
    [["-u", "new", "src/a.test.ts"], ["-u", "new", "src/a.test.ts"]],
    [["-t", "name", "-u"], ["-t", "name", "-u"]],
  ])("makes vitest see the named files: %j", (args, passed) => {
    expect(vitestArgs(args, cwd)).toEqual(passed);
  });
});
