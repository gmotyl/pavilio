import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

/**
 * The type gate: `pnpm lint` typechecks both the client (tsconfig.json) and the
 * server (tsconfig.node.json) configs, runs in pre-push ahead of knip and the
 * slow project, and is no longer part of `vite build`. The fast run (`pnpm test`)
 * is not a push gate: CI's `unit` job runs it, after typecheck and knip.
 */
const REPO_ROOT = resolve(__dirname, "../../..");

function scripts(manifest: string): Record<string, string> {
  return (
    JSON.parse(readFileSync(join(REPO_ROOT, manifest), "utf8")) as {
      scripts?: Record<string, string>;
    }
  ).scripts ?? {};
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

  it("CI unit job runs typecheck, then knip, then the unit tests", () => {
    const workflow = readFileSync(join(REPO_ROOT, ".github/workflows/test.yml"), "utf8");
    const lint = workflow.search(/^\s*run: pnpm lint\s*$/m);
    const knip = workflow.search(/^\s*run: pnpm knip\s*$/m);
    const test = workflow.search(/^\s*run: pnpm test\s*$/m);
    expect(lint).toBeGreaterThanOrEqual(0);
    expect(knip).toBeGreaterThan(lint);
    expect(test).toBeGreaterThan(knip);
  });

  it("root lint delegates to the panel", () => {
    expect(scripts("package.json").lint).toBe("pnpm -C panel lint");
  });
});
