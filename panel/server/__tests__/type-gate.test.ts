import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parse as parseYaml } from "yaml";

/**
 * The type gate: `pnpm lint` typechecks both the client (tsconfig.json) and the
 * server (tsconfig.node.json) configs, runs in pre-push ahead of knip and the
 * slow project, and is no longer part of `vite build`. The fast run (`pnpm test`)
 * is not a push gate: CI runs it in the `tests` job, beside the `static` job (lint,
 * knip, build), and the required `unit` check waits for both.
 */
const REPO_ROOT = resolve(__dirname, "../../..");

function scripts(manifest: string): Record<string, string> {
  return (
    JSON.parse(readFileSync(join(REPO_ROOT, manifest), "utf8")) as {
      scripts?: Record<string, string>;
    }
  ).scripts ?? {};
}

interface Job {
  if?: string;
  needs?: string | string[];
  strategy?: { matrix?: unknown; "fail-fast"?: boolean };
  steps: { name?: string; if?: string; run?: string }[];
}

function ciJobs(): Record<string, Job> {
  const workflow = readFileSync(join(REPO_ROOT, ".github/workflows/test.yml"), "utf8");
  return (parseYaml(workflow) as { jobs: Record<string, Job> }).jobs;
}

describe("type gate", () => {
  it("panel lint typechecks both the client and the server config", () => {
    const lint = scripts("panel/package.json").lint ?? "";
    expect(lint).toMatch(/tsc\b[^&]*--noEmit[^&]*-p tsconfig\.json(\s|$)/);
    expect(lint).toMatch(/tsc\b[^&]*--noEmit[^&]*-p tsconfig\.node\.json(\s|$)/);
  });

  it("panel build does not typecheck", () => {
    const build = scripts("panel/package.json").build ?? "";
    expect(build).toContain("vite build");
    expect(build).not.toMatch(/\blint\b/);
    expect(build).not.toMatch(/\btsc\b/);
  });

  it("pre-push runs lint, then knip, then only the slow project", () => {
    // Commands only: comment lines may name `pnpm test` to explain its absence.
    const hook = readFileSync(join(REPO_ROOT, "panel/.husky/pre-push"), "utf8")
      .split("\n")
      .filter((line) => !line.trim().startsWith("#"))
      .join("\n");
    const lint = hook.search(/^\s*pnpm lint\b/m);
    const knip = hook.search(/^\s*pnpm knip\b/m);
    const slow = hook.search(/\bpnpm test:slow\b/);
    expect(lint).toBeGreaterThanOrEqual(0);
    expect(knip).toBeGreaterThan(lint);
    expect(slow).toBeGreaterThan(knip);
    // The fast run is CI's `unit` check, never a push gate.
    expect(hook).not.toMatch(/\bpnpm test(?!:)/);
  });

  it("CI static job runs lint, knip and build", () => {
    const { static: job } = ciJobs();
    expect(job).toBeDefined();
    const runs = job.steps.map((step) => step.run);
    expect(job.steps.find((step) => step.name === "Lint")?.run).toBe("pnpm lint");
    expect(runs).toContain("pnpm knip");
    expect(runs).toContain("pnpm build");
    // Only a docs-only run may skip it.
    expect(job.needs).toBe("changes");
    expect(job.if).toBe("needs.changes.outputs.docs_only != 'true'");
  });

  it("CI unit job waits for every other job and always runs", () => {
    const { unit, ...others } = ciJobs();
    expect(Object.keys(others).sort()).toEqual(["changes", "guard", "static", "tests"]);
    expect([unit.needs].flat().sort()).toEqual(Object.keys(others).sort());
    expect(unit.if).toBe("always()");
  });

  it("CI tests job takes its matrix from the changes job and does not fail fast", () => {
    const { tests } = ciJobs();
    expect(tests).toBeDefined();
    expect(tests.needs).toBe("changes");
    expect(tests.strategy?.matrix).toBe("${{ fromJSON(needs.changes.outputs.matrix) }}");
    expect(tests.strategy?.["fail-fast"]).toBe(false);
  });

  it("root lint delegates to the panel", () => {
    expect(scripts("package.json").lint).toBe("pnpm -C panel lint");
  });
});
