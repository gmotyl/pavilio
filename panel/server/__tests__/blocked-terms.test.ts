import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
  // Git exports these into hooks in linked worktrees; inherited, they would
  // point every fixture git call at the real repository.
  delete base.GIT_DIR;
  delete base.GIT_WORK_TREE;
  delete base.GIT_INDEX_FILE;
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

function run(args: string[] = [], extra: Record<string, string> = {}, input?: string) {
  const r = spawnSync("bash", [SCRIPT, ...args], { cwd: repo, env: env(extra), encoding: "utf8", input });
  return { status: r.status, stderr: r.stderr };
}

function runFull(args: string[], extra: Record<string, string>, input?: string) {
  const r = spawnSync("bash", [SCRIPT, ...args], { cwd: repo, env: env(extra), encoding: "utf8", input });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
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

  // Root reads a mode-000 file anyway, so the unreadable case cannot be staged.
  it.skipIf(process.getuid?.() === 0)("fails closed on a list it cannot read", () => {
    const list = join(sandbox, "list");
    writeFileSync(list, "secretcorp\n");
    chmodSync(list, 0o000);
    commit("a.txt", "SecretCorp\n");
    const r = run([], { PAVILIO_BLOCKED_TERMS_FILE: list });
    chmodSync(list, 0o600);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("could not read the list");
    // A list path that is not a regular file fails closed as well.
    const dir = run([], { PAVILIO_BLOCKED_TERMS_FILE: sandbox });
    expect(dir.status).toBe(2);
    expect(dir.stderr).toContain("could not read the list");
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

  it("fails on a term added then removed inside the range, naming only the commit", () => {
    const base = git(["rev-parse", "HEAD"]);
    commit("notes/a.txt", "ok\nvisit acme.example.com\n", "add notes");
    const adding = git(["rev-parse", "--short", "HEAD"]);
    commit("notes/a.txt", "ok\n", "tidy notes");
    const removing = git(["rev-parse", "--short", "HEAD"]);
    // The final tree is clean, so only the range finds it.
    expect(run([], { PAVILIO_BLOCKED_TERMS: "acme" }).status).toBe(0);
    const r = run([`${base}..HEAD`], { PAVILIO_BLOCKED_TERMS: "acme" });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain(`commit ${adding}`);
    expect(r.stderr).not.toContain(removing);
    expect(r.stderr).not.toContain("notes/a.txt");
    expect(r.stderr.toLowerCase()).not.toContain("acme");
  });

  it("fails on a path added then renamed away inside the range", () => {
    const base = git(["rev-parse", "HEAD"]);
    // Clean content; the term is only in the intermediate commit's path.
    commit("acme/x.txt", "clean\n", "add x");
    const adding = git(["rev-parse", "--short", "HEAD"]);
    git(["mv", "acme/x.txt", "x.txt"]);
    git(["commit", "-q", "-m", "move x"]);
    const moving = git(["rev-parse", "--short", "HEAD"]);
    // The tip's tree and paths are clean, so only the range finds it.
    expect(run([], { PAVILIO_BLOCKED_TERMS: "acme" }).status).toBe(0);
    const r = run([`${base}..HEAD`], { PAVILIO_BLOCKED_TERMS: "acme" });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain(`blocked term in a path added by commit ${adding}`);
    expect(r.stderr).not.toContain(moving);
    // The +++ header is judged as a path, never as an added line.
    expect(r.stderr).not.toContain("line added");
    expect(r.stderr).not.toContain("x.txt");
    expect(r.stderr.toLowerCase()).not.toContain("acme");
  });

  it("scans the tree at --rev instead of HEAD", () => {
    git(["checkout", "-q", "-b", "other"]);
    commit("b.txt", "acme\n", "add b");
    const other = git(["rev-parse", "HEAD"]);
    git(["checkout", "-q", "main"]);
    expect(run([], { PAVILIO_BLOCKED_TERMS: "acme" }).status).toBe(0);
    const r = run(["--rev", other], { PAVILIO_BLOCKED_TERMS: "acme" });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("b.txt:1");
    expect(run(["--rev", "nope"], { PAVILIO_BLOCKED_TERMS: "acme" }).status).toBe(2);
  });

  it("checks the paths at --rev too", () => {
    git(["checkout", "-q", "-b", "other"]);
    commit("acme/b.txt", "clean\n", "add b");
    const other = git(["rev-parse", "HEAD"]);
    git(["checkout", "-q", "main"]);
    expect(run([], { PAVILIO_BLOCKED_TERMS: "acme" }).status).toBe(0);
    const r = run(["--rev", other], { PAVILIO_BLOCKED_TERMS: "acme" });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("1 tracked path(s)");
    expect(r.stderr.toLowerCase()).not.toContain("acme");
  });

  it("fails on a term introduced only by a merge commit", () => {
    const base = git(["rev-parse", "HEAD"]);
    git(["checkout", "-q", "-b", "side"]);
    commit("side.txt", "clean\n", "side work");
    git(["checkout", "-q", "main"]);
    commit("main.txt", "clean\n", "main work");
    // An "evil merge": neither parent holds the line, only the merge itself.
    git(["merge", "-q", "--no-ff", "--no-commit", "side"]);
    writeFileSync(join(repo, "evil.txt"), "visit acme.example.com\n");
    git(["add", "--", "evil.txt"]);
    git(["commit", "-q", "-m", "merge side"]);
    const merge = git(["rev-parse", "--short", "HEAD"]);
    commit("evil.txt", "clean\n", "tidy");
    // The final tree is clean, so only the range finds it.
    expect(run([], { PAVILIO_BLOCKED_TERMS: "acme" }).status).toBe(0);
    const r = run([`${base}..HEAD`], { PAVILIO_BLOCKED_TERMS: "acme" });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain(`commit ${merge}`);
    expect(r.stderr.toLowerCase()).not.toContain("acme");
  });

  it("a malformed list exits 2 without printing it", () => {
    commit("a.txt", "acme\n");
    const base = git(["rev-parse", "HEAD~1"]);
    const terms = { PAVILIO_BLOCKED_TERMS: "example\\.com\nacme(" };
    for (const r of [
      runFull([], terms),
      runFull([`${base}..HEAD`], terms),
      runFull(["--text"], terms, "acme\n"),
    ]) {
      expect(r.status).toBe(2);
      expect(r.stderr).toContain("invalid");
      expect(r.stdout.toLowerCase()).not.toContain("acme");
      expect(r.stderr.toLowerCase()).not.toContain("acme");
      expect(r.stderr.toLowerCase()).not.toContain("example");
    }
  });

  it("--text fails on a matching stdin and ignores the tree", () => {
    // A dirty tree must not leak into --text: stdin decides alone.
    commit("c.txt", "acme\n");
    expect(run(["--text"], { PAVILIO_BLOCKED_TERMS: "acme" }, "PR body about ACME\n").status).toBe(1);
    expect(run(["--text"], { PAVILIO_BLOCKED_TERMS: "acme" }, "a clean PR body\n")).toEqual({ status: 0, stderr: "" });
  });

  it("--text --require without a list exits 2", () => {
    expect(run(["--text", "--require"], {}, "anything\n").status).toBe(2);
    expect(run(["--text"], {}, "acme\n").status).toBe(0);
  });

  it("never prints the matched term in any mode", () => {
    const base = git(["rev-parse", "HEAD"]);
    commit("acme/d.txt", "acme\n", "acme commit");
    const head = git(["rev-parse", "HEAD"]);
    const terms = { PAVILIO_BLOCKED_TERMS: "acme" };
    for (const r of [
      runFull([], terms),
      runFull([`${base}..HEAD`], terms),
      runFull(["--rev", head], terms),
      runFull(["--text"], terms, "acme\n"),
    ]) {
      expect(r.status).toBe(1);
      expect(r.stdout.toLowerCase()).not.toContain("acme");
      expect(r.stderr.toLowerCase()).not.toContain("acme");
    }
  });
});
