import { describe, it, expect } from "vitest";
import { globSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import config from "../../vitest.config";

/**
 * The contract between the four vitest projects and the pre-push hook.
 *
 * `pnpm test` runs `browser` and `node` — the in-process suites — and `layout`,
 * the `*.layout.test.tsx` suites in real Chromium. The suites that
 * drive real processes (shell scripts, the panel launcher, git sync, the shutdown
 * flush, the speech hooks) live in `node-slow`, which a push runs only when it
 * touches what those suites execute. That split holds only while three things agree: the slow
 * project's allowlist, the `node` project's excludes, and the hook's `SLOW`
 * subject pattern. A new process-driving suite that lands in `node` instead, or
 * a slow suite whose subject the pattern misses, silently stops being run.
 */
const PANEL = resolve(__dirname, "../..");

const SLOW_INCLUDE = [
  "server/__tests__/{setup-sh,update-sh,pull-sh,machine-id-sh,consumer-push-guard,blocked-terms,commit-hooks,pre-push-hook,pm,panel-ctl,entry-args,launcher-toolchain,setup-codex,setup-shortcut}.test.ts",
  "server/lib/__tests__/{entryArgs,syncRepo,syncRole,trackedFiles,terminal-manager.close.integration,shutdown-preferences}.test.ts",
  "server/lib/push/__tests__/markIcon.runtime.test.ts",
  "server/lib/wiki/__tests__/cli-script.test.ts",
  "scripts/__tests__/{install-speech-hook,install-leak-guard,install-pocket.runtime,test-queue}.test.ts",
  "hooks/__tests__/*.test.ts",
];

interface ProjectTest {
  name?: string;
  include?: string[];
  exclude?: string[];
  testTimeout?: number;
  fileParallelism?: boolean;
  pool?: string;
  sequence?: { groupOrder?: number };
}

function project(name: string): ProjectTest {
  const projects = (config as { test?: { projects?: Array<{ test?: ProjectTest }> } }).test?.projects ?? [];
  const found = projects.find((p) => p.test?.name === name)?.test;
  if (!found) throw new Error(`no vitest project named ${name}`);
  return found;
}

/** Expand vitest-style globs (brace sets included) against the panel tree. */
function expand(patterns: string[], exclude: string[] = []): string[] {
  const files = new Set<string>();
  for (const pattern of patterns) {
    for (const file of globSync(pattern, { cwd: PANEL, exclude: (f) => f === "node_modules" })) files.add(file);
  }
  const excluded = new Set(exclude.flatMap((p) => globSync(p, { cwd: PANEL, exclude: (f) => f === "node_modules" })));
  return [...files].filter((f) => !excluded.has(f)).sort();
}

const slowFiles = () => expand(SLOW_INCLUDE);

function slowPattern(): RegExp {
  const hook = readFileSync(join(PANEL, ".husky/pre-push"), "utf8");
  const m = hook.match(/^SLOW='([^']+)'$/m);
  if (!m) throw new Error("pre-push defines no SLOW='…' subject pattern");
  return new RegExp(m[1]);
}

describe("test projects", () => {
  it("node-slow include is exactly the allowlisted process-driving suites", () => {
    const slow = project("node-slow");
    expect(slow.include).toEqual(SLOW_INCLUDE);
    expect(slow.sequence?.groupOrder).toBe(3);
    expect(slow.fileParallelism).toBe(false);
    expect(slow.testTimeout).toBe(120_000);
    // default pool (forks): these suites chdir, mutate env and spawn children
    expect(slow.pool).toBeUndefined();
    expect(slowFiles()).toHaveLength(31);
  });

  it("the test scripts run these projects, all but watch mode through run-tests.mjs", () => {
    const { scripts } = JSON.parse(readFileSync(join(PANEL, "package.json"), "utf8"));
    expect(scripts).toMatchObject({
      test: "node scripts/run-tests.mjs --project browser --project node --project layout --",
      "test:slow": "node scripts/run-tests.mjs --project node-slow --",
      "test:all": "node scripts/run-tests.mjs --",
      "test:watch": "vitest",
    });
  });

  it("layout runs after node, and browser (jsdom) leaves its suites to it", () => {
    const layout = project("layout");
    const browser = project("browser");
    expect(layout.sequence?.groupOrder).toBe(2);
    expect(browser.exclude).toContain("**/*.layout.test.tsx");
    // jsdom reports zero boxes, so a layout suite there would fail or pass vacuously
    const layoutFiles = expand(layout.include ?? []);
    expect(layoutFiles.length).toBeGreaterThan(0);
    const jsdom = expand(browser.include ?? [], browser.exclude ?? []);
    for (const file of layoutFiles) expect(jsdom).not.toContain(file);
  });

  it("the node project excludes every node-slow suite", () => {
    const node = project("node");
    const browser = project("browser");
    const layout = project("layout");
    const fast = [
      ...expand(node.include ?? [], node.exclude ?? []),
      ...expand(browser.include ?? [], browser.exclude ?? []),
      ...expand(layout.include ?? [], layout.exclude ?? []),
    ];
    for (const file of slowFiles()) expect(fast).not.toContain(file);
    // excluding the slow suites must not drop the defaults (node_modules, dist)
    expect(node.exclude).toEqual(expect.arrayContaining(["**/node_modules/**"]));
  });

  it("no fast-run test carries a per-test timeout of a second or more", () => {
    const node = project("node");
    const browser = project("browser");
    const layout = project("layout");
    const fast = [
      ...expand(node.include ?? [], node.exclude ?? []),
      ...expand(browser.include ?? [], browser.exclude ?? []),
      ...expand(layout.include ?? [], layout.exclude ?? []),
    ];
    expect(fast.length).toBeGreaterThan(100);

    const offenders: string[] = [];
    for (const file of fast) {
      readFileSync(join(PANEL, file), "utf8")
        .split("\n")
        .forEach((line, i) => {
          // `}, 30_000);` or `}, { timeout: 30_000 });` closing an it/test,
          // or `it("…", { timeout: 30_000 }, …)`
          const closing = line.match(/^\s*\},\s*(?:\{\s*timeout:\s*)?([\d_]+)(?:\s*\})?\);?\s*$/);
          const options = line.match(/^\s*(?:it|test)(?:\.\w+)*\(.*\{\s*timeout:\s*([\d_]+)/);
          const ms = Number((closing?.[1] ?? options?.[1] ?? "0").replace(/_/g, ""));
          if (ms >= 1000) offenders.push(`${file}:${i + 1}: ${line.trim()}`);
        });
    }
    expect(offenders).toEqual([]);
  });

  it("the pre-push subject pattern matches every node-slow suite", () => {
    const slow = slowPattern();
    const missed = slowFiles().filter((f) => !slow.test(`panel/${f}`));
    expect(missed).toEqual([]);
    // and the root launchers those suites execute, extensionless ones included
    for (const subject of ["scripts/update.sh", "scripts/pull", "scripts/pm", "scripts/panel", "scripts/setup:codex", "scripts/setup:shortcut", "scripts/machine-id", "panel/server/lib/hostname.ts", "panel/server/index.ts", "panel/server/dev.ts", "panel/server/lib/entryArgs.ts", "scripts/sync-role", "scripts/git-hooks/pre-push", "panel/.husky/pre-push", "panel/.husky/pre-commit", "panel/.husky/commit-msg", "panel/server/lib/syncRole.ts", "panel/server/lib/sync-role-cli.ts", "panel/server/lib/trackedFiles.ts", "panel/server/lib/wiki/cli.ts", "panel/server/lib/push/markIcon.ts", "panel/server/lib/shutdown.ts", "panel/server/lib/preferences-store.ts"]) {
      expect(slow.test(subject), subject).toBe(true);
    }
    // In-process suites of the same subjects: a push that touches only them needs no slow run.
    for (const fast of ["shutdown-crash-log", "shutdown-sessions", "preferences-store"]) {
      expect(slow.test(`panel/server/lib/__tests__/${fast}.test.ts`), fast).toBe(false);
    }
  });

  it("the pre-push subject pattern ignores src-only changes", () => {
    const slow = slowPattern();
    const src = expand(["src/**/*"]);
    expect(src.length).toBeGreaterThan(100);
    const hits = src.filter((f) => slow.test(`panel/${f}`));
    expect(hits).toEqual([]);
  });
});
