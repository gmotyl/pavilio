import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";

/**
 * Runs the `Lane` step's script, as the workflow file has it, in a temporary git repo.
 * One repo serves every case: each builds its commits from `base` on a detached HEAD.
 */
const REPO_ROOT = resolve(__dirname, "../../../..");

interface Step {
  name?: string;
  run?: string;
}
const workflow = parseYaml(readFileSync(join(REPO_ROOT, ".github/workflows/test.yml"), "utf8")) as {
  jobs: { changes: { steps: Step[] } };
};
const script = workflow.jobs.changes.steps.find((step) => step.name === "Lane")?.run ?? "";

let sandbox: string;
let repo: string;
let base: string;

// The identity test-setup.node.ts sets for every fixture.
const FIXTURE_IDENTITY = /^GIT_(AUTHOR|COMMITTER)_(NAME|EMAIL)$/;

function env(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  // Nothing of the caller's git gets in: core.quotePath has to be git's default, and a
  // commit.gpgSign would make the fixture commits ask for a key. Config arrives by many
  // variables (GIT_CONFIG_*, GIT_TEMPLATE_DIR, what `git -c` exports) and the repo's
  // location by others, so every GIT_* goes rather than a list of them.
  const inherited = Object.entries(process.env).filter(
    ([name]) => !name.startsWith("GIT_") || FIXTURE_IDENTITY.test(name),
  );
  return {
    ...Object.fromEntries(inherited),
    HOME: sandbox,
    XDG_CONFIG_HOME: sandbox,
    GIT_CONFIG_GLOBAL: join(sandbox, "gitconfig"),
    GIT_CONFIG_NOSYSTEM: "1",
    ...extra,
  };
}

function git(...args: string[]): string {
  return execFileSync("git", args, { cwd: repo, env: env(), encoding: "utf8" }).trim();
}

function write(path: string, text = `${path}\n`): void {
  mkdirSync(dirname(join(repo, path)), { recursive: true });
  writeFileSync(join(repo, path), text);
}

function commit(): string {
  git("add", "-A");
  git("commit", "-q", "-m", "change");
  return git("rev-parse", "HEAD");
}

function move(from: string, to: string): void {
  mkdirSync(dirname(join(repo, to)), { recursive: true });
  renameSync(join(repo, from), join(repo, to));
}

/** Checks out what GitHub builds for a PR: a merge of the current HEAD into `base`. */
function checkoutPrMerge(): void {
  // `base` is an ancestor of the PR here, so the merge has the PR's own tree.
  git("checkout", "-q", git("commit-tree", "HEAD^{tree}", "-p", base, "-p", "HEAD", "-m", "merge"));
}

function runStep(event: string): { status: number | null; docsOnly: string | undefined } {
  const output = join(sandbox, "output");
  writeFileSync(output, "");
  const { status } = spawnSync("bash", ["-e", "-c", script], {
    cwd: repo,
    env: env({ EVENT: event, RUNNER_TEMP: sandbox, GITHUB_OUTPUT: output }),
  });
  return { status, docsOnly: readFileSync(output, "utf8").match(/^docs_only=(.*)$/m)?.[1] };
}

describe("the workflow's Lane step", () => {
  beforeAll(() => {
    sandbox = mkdtempSync(join(tmpdir(), "lane-step-"));
    repo = join(sandbox, "repo");
    mkdirSync(repo);
    git("init", "-q");
    cpSync(join(REPO_ROOT, "panel/scripts/ci/lane.mjs"), join(repo, "panel/scripts/ci/lane.mjs"));
    write("docs/notes.md");
    write("panel/src/a.ts");
    base = commit();
  });

  afterAll(() => rmSync(sandbox, { recursive: true, force: true }));

  function startFromBase(): void {
    git("checkout", "-q", "--detach", base);
    git("update-ref", "refs/remotes/origin/main", base);
  }

  it("still sees the PR's code commit after the base branch gained it", () => {
    startFromBase();
    write("panel/src/b.ts");
    const code = commit();
    write("docs/b.md");
    commit();
    checkoutPrMerge();
    git("update-ref", "refs/remotes/origin/main", code);
    expect(runStep("pull_request")).toEqual({ status: 0, docsOnly: "false" });
  });

  it("gives a docs-only run to a docs file with a non-ASCII name", () => {
    startFromBase();
    write("docs/café.md");
    commit();
    checkoutPrMerge();
    expect(runStep("pull_request")).toEqual({ status: 0, docsOnly: "true" });
  });

  it.each([
    ["docs/notes.md", "panel/src/notes.md"],
    ["panel/src/a.ts", "docs/a.ts"],
  ])("gives the full run to a rename of %s to %s", (from, to) => {
    startFromBase();
    move(from, to);
    commit();
    checkoutPrMerge();
    expect(runStep("pull_request")).toEqual({ status: 0, docsOnly: "false" });
  });

  it("fails on a pull request whose HEAD is not a merge commit", () => {
    startFromBase();
    write("docs/b.md");
    commit();
    const { status, docsOnly } = runStep("pull_request");
    expect(status).toEqual(expect.any(Number));
    expect(status).not.toBe(0);
    expect(docsOnly).toBeUndefined();
  });

  it("gives the full run to a push, whose HEAD may have one parent", () => {
    startFromBase();
    write("docs/b.md");
    commit();
    expect(runStep("push")).toEqual({ status: 0, docsOnly: "false" });
  });
});
