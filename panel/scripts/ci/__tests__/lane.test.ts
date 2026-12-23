import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { BROWSER_SHARDS, decideLane } from "../lane.mjs";

const PANEL = resolve(__dirname, "../../..");
const LANE = resolve(PANEL, "scripts/ci/lane.mjs");

const DOCS_ONLY = { docsOnly: true, matrix: { include: [{ project: "node" }] } };

const fullLaneEntries = () => decideLane("push", []).matrix.include;

function runCli(event: string, stdin: string): string {
  return execFileSync(process.execPath, [LANE, event], { input: stdin, encoding: "utf8" });
}

describe("decideLane", () => {
  it.each([
    [["skills/pavilio-grill/SKILL.md"]],
    [["skills/pavilio-grill/helper.sh"]],
    [["docs/agents.md"]],
    [["docs/img/panel.png"]],
    [["README.md"]],
    [["projects/example/notes/a.md"]],
    [["README.md", "docs/agents.md", "skills/a/SKILL.md"]],
  ])("docs allowlist paths give a docs-only lane with the node project only: %j", (paths) => {
    expect(decideLane("pull_request", paths)).toEqual(DOCS_ONLY);
  });

  it.each([
    [["panel/README.md"]],
    [["panel/docs/a.md"]],
    [[".pavilio/preferences.example.json"]],
    [["scripts/update.sh"]],
    [["panel/src/a.ts"]],
    [[".github/workflows/test.yml"]],
    [["skills-extra/a.txt"]],
    [["docs-site/x.ts"]],
    [["notes-md"]],
    [["README.mdx"]],
    [["README.md", "panel/src/App.tsx"]],
  ])("a path outside the allowlist gives the full lane: %j", (paths) => {
    const lane = decideLane("pull_request", paths);
    expect(lane.docsOnly).toBe(false);
    expect(lane.matrix.include).toEqual(fullLaneEntries());
  });

  it("an empty path list gives the full lane", () => {
    const lane = decideLane("pull_request", []);
    expect(lane.docsOnly).toBe(false);
    expect(lane.matrix.include).toEqual(fullLaneEntries());
  });

  it("a push event gives the full lane even for markdown-only paths", () => {
    const lane = decideLane("push", ["README.md"]);
    expect(lane.docsOnly).toBe(false);
    expect(lane.matrix.include).toEqual(fullLaneEntries());
  });

  it("both sides of a rename are judged", () => {
    expect(decideLane("pull_request", ["docs/notes.md", "panel/src/notes.md"]).docsOnly).toBe(false);
  });

  it("the full lane has one browser entry per shard", () => {
    const shards = fullLaneEntries()
      .filter((entry) => entry.project === "browser")
      .map((entry) => entry.shard);
    expect(shards).toEqual(
      Array.from({ length: BROWSER_SHARDS }, (_, i) => `${i + 1}/${BROWSER_SHARDS}`),
    );
    const others = fullLaneEntries().filter((entry) => entry.project !== "browser");
    expect(others).toEqual([{ project: "node" }, { project: "layout" }]);
  });

  it("the full lane covers exactly the projects of the pnpm test script", () => {
    const { scripts } = JSON.parse(readFileSync(resolve(PANEL, "package.json"), "utf8")) as {
      scripts: { test: string };
    };
    const named = [...scripts.test.matchAll(/--project[ =](\S+)/g)].map((match) => match[1]);
    const inMatrix = [...new Set(fullLaneEntries().map((entry) => entry.project))];
    expect(named.length).toBeGreaterThan(0);
    expect(inMatrix.sort()).toEqual(named.sort());
  });
});

describe("lane CLI", () => {
  it("the CLI prints docs_only and matrix in GITHUB_OUTPUT format", () => {
    expect(runCli("pull_request", "\nREADME.md\n\ndocs/agents.md\n")).toBe(
      'docs_only=true\nmatrix={"include":[{"project":"node"}]}\n',
    );
    const full = JSON.stringify({ include: fullLaneEntries() });
    expect(runCli("pull_request", "README.md\npanel/src/a.ts\n")).toBe(
      `docs_only=false\nmatrix=${full}\n`,
    );
    expect(runCli("pull_request", "\n")).toBe(`docs_only=false\nmatrix=${full}\n`);
  });
});
