import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

/**
 * scripts/git-hooks/blocked-terms — refuses tracked content, paths or commit
 * messages that match a private list, and never prints the matched text.
 * Each case runs the real script with bash in a sandbox repo (hence node-slow).
 */

const SCRIPT = join(resolve(__dirname, "../../.."), "scripts", "git-hooks", "blocked-terms");

let sandbox: string;
let repo: string;

function env(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const base = { ...process.env };
  delete base.PAVILIO_BLOCKED_TERMS;
  delete base.PAVILIO_BLOCKED_TERMS_FILE;
  return {
    ...base,
    XDG_CONFIG_HOME: join(sandbox, "config"),
    GIT_CONFIG_GLOBAL: join(sandbox, "gitconfig"),
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "t",
    GIT_AUTHOR_EMAIL: "t@example.com",
    GIT_COMMITTER_NAME: "t",
    GIT_COMMITTER_EMAIL: "t@example.com",
    ...extra,
  };
}

function git(args: string[]) {
  const r = spawnSync("git", args, { cwd: repo, env: env(), encoding: "utf8" });
  expect(r.status, `git ${args.join(" ")}: ${r.stderr}`).toBe(0);
  return r.stdout.trim();
}

function commit(path: string, content: string, message = `edit ${path}`) {
  mkdirSync(join(repo, path, ".."), { recursive: true });
  writeFileSync(join(repo, path), content);
  git(["add", "--", path]);
  git(["commit", "-q", "-m", message]);
}

function run(args: string[] = [], extra: Record<string, string> = {}) {
  const r = spawnSync("bash", [SCRIPT, ...args], { cwd: repo, env: env(extra), encoding: "utf8" });
  return { status: r.status, stderr: r.stderr };
}

beforeEach(() => {
  sandbox = mkdtempSync(join(tmpdir(), "blocked-terms-"));
  repo = join(sandbox, "repo");
  mkdirSync(repo);
  git(["init", "-q", "-b", "main"]);
  commit("README.md", "hello\n");
});

afterEach(() => {
  rmSync(sandbox, { recursive: true, force: true });
});

describe("blocked-terms", () => {
  it("is a quiet no-op without a list", () => {
    commit("a.txt", "secretcorp\n");
    expect(run()).toEqual({ status: 0, stderr: "" });
  });

  it("fails with --require when no list is configured", () => {
    const r = run(["--require"]);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("no list configured");
  });

  it("passes a clean tree", () => {
    expect(run(["--require"], { PAVILIO_BLOCKED_TERMS: "secretcorp" }).status).toBe(0);
  });

  it("reports path:line, never the matched text, case-insensitively", () => {
    commit("src/a.ts", "ok\nhost = git.SecretCorp.internal\n");
    const r = run([], { PAVILIO_BLOCKED_TERMS: "secretcorp\\.internal" });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("src/a.ts:2");
    expect(r.stderr.toLowerCase()).not.toContain("secretcorp");
  });

  it("reads the list file from XDG_CONFIG_HOME and ignores comments and blank lines", () => {
    mkdirSync(join(sandbox, "config", "pavilio"), { recursive: true });
    writeFileSync(join(sandbox, "config", "pavilio", "blocked-terms"), "# a comment\n\nsecretcorp\r\n");
    commit("a.txt", "SecretCorp\n");
    expect(run().status).toBe(1);
    commit("a.txt", "clean\n");
    expect(run().status).toBe(0);
  });

  it("masks a path that holds a term", () => {
    commit("secretcorp/notes.md", "secretcorp\n");
    const r = run([], { PAVILIO_BLOCKED_TERMS: "secretcorp" });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("<blocked path>:1");
    expect(r.stderr).toContain("1 tracked path(s)");
    expect(r.stderr.toLowerCase()).not.toContain("secretcorp");
  });

  it("scans commit messages in the range and reports the hash only", () => {
    const base = git(["rev-parse", "HEAD"]);
    commit("b.txt", "clean\n", "fix the SecretCorp login");
    const short = git(["rev-parse", "--short", "HEAD"]);
    const r = run([`${base}..HEAD`], { PAVILIO_BLOCKED_TERMS: "secretcorp" });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain(`commit ${short}`);
    expect(r.stderr.toLowerCase()).not.toContain("secretcorp");
    // Without the range only the tree is scanned, and the tree is clean.
    expect(run([], { PAVILIO_BLOCKED_TERMS: "secretcorp" }).status).toBe(0);
  });

  it("rejects a bad range", () => {
    expect(run(["nope..HEAD"], { PAVILIO_BLOCKED_TERMS: "x" }).status).toBe(2);
  });
});
