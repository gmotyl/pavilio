import { describe, it, expect } from "vitest";
import { spawnSync } from "node:child_process";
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
  outputs?: Record<string, string>;
  if?: string;
  needs?: string | string[];
  strategy?: { matrix?: unknown; "fail-fast"?: boolean };
  steps: { id?: string; name?: string; if?: string; run?: string; env?: Record<string, string> }[];
}

function ciJobs(): Record<string, Job> {
  const workflow = readFileSync(join(REPO_ROOT, ".github/workflows/test.yml"), "utf8");
  return (parseYaml(workflow) as { jobs: Record<string, Job> }).jobs;
}

/** The CI step whose script contains `text`. */
function stepRunning(job: Job, text: string) {
  const found = job.steps.filter((step) => step.run?.includes(text));
  expect(found).toHaveLength(1);
  return found[0];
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

  const GREEN = {
    GUARD: "success",
    CHANGES: "success",
    STATIC: "success",
    TESTS: "success",
    DOCS_ONLY: "false",
  };
  it.each([
    { name: "all success", env: {}, green: true },
    { name: "docs-only, static skipped", env: { STATIC: "skipped", DOCS_ONLY: "true" }, green: true },
    { name: "static skipped, not docs-only", env: { STATIC: "skipped" }, green: false },
    ...["GUARD", "CHANGES", "STATIC", "TESTS"].flatMap((job) =>
      ["failure", "cancelled"].map((result) => ({
        name: `${job} ${result}`,
        env: { [job]: result },
        green: false,
      })),
    ),
    // Only static may be skipped, whatever the lane.
    ...["GUARD", "CHANGES", "TESTS"].flatMap((job) =>
      ["false", "true"].map((docsOnly) => ({
        name: `${job} skipped, docs_only ${docsOnly}`,
        env: { [job]: "skipped", DOCS_ONLY: docsOnly },
        green: false,
      })),
    ),
  ])("CI unit job's verdict: $name", ({ env, green }) => {
    const { steps } = ciJobs().unit;
    expect(steps).toHaveLength(1);
    const { status } = spawnSync("bash", ["-e", "-c", steps[0].run ?? ""], {
      env: { PATH: process.env.PATH, ...GREEN, ...env },
    });
    // A number: a script killed by a signal or never started has no verdict.
    expect(status).toEqual(expect.any(Number));
    expect(status === 0).toBe(green);
  });

  it("CI unit job reads each result from the job of that name", () => {
    expect(ciJobs().unit.steps[0].env).toEqual({
      GUARD: "${{ needs.guard.result }}",
      CHANGES: "${{ needs.changes.result }}",
      STATIC: "${{ needs.static.result }}",
      TESTS: "${{ needs.tests.result }}",
      DOCS_ONLY: "${{ needs.changes.outputs.docs_only }}",
    });
  });

  it("CI changes job hands on the lane step's own outputs", () => {
    const { changes } = ciJobs();
    expect(stepRunning(changes, "lane.mjs").id).toBe("lane");
    expect(changes.outputs).toEqual({
      docs_only: "${{ steps.lane.outputs.docs_only }}",
      matrix: "${{ steps.lane.outputs.matrix }}",
    });
  });

  it("no CI job or step may fail without turning its job red", () => {
    const lenient = Object.entries(ciJobs()).flatMap(([name, job]) =>
      [job, ...job.steps].filter((part) => "continue-on-error" in part).map(() => name),
    );
    expect(lenient).toEqual([]);
  });

  it("CI tests job runs its matrix entry, and the named slow suites only for node", () => {
    const { tests } = ciJobs();
    const run = stepRunning(tests, '--project "$PROJECT"');
    expect(run.run).toContain('${SHARD:+"--shard=$SHARD"}');
    expect(run.env).toEqual({ PROJECT: "${{ matrix.project }}", SHARD: "${{ matrix.shard }}" });
    for (const suite of ["markIcon.runtime", "shutdown-preferences"]) {
      const step = stepRunning(tests, suite);
      expect(step.run).toBe(`pnpm -C panel exec vitest run --project node-slow ${suite}`);
      expect(step.if).toBe("matrix.project == 'node'");
    }
  });

  it("root lint delegates to the panel", () => {
    expect(scripts("package.json").lint).toBe("pnpm -C panel lint");
  });
});
