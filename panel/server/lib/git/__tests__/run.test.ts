import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { execFileSync } from "child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { gitSafeEnv } from "../../gitEnv";
import { gitAnsweredNo, gitExitedNonZero, hookEnv, readEnv, runGit } from "../run";

let repo = "";

const git = (args: string[], cwd = repo) => execFileSync("git", args, { cwd, env: gitSafeEnv(), encoding: "utf-8" });

const failure = (run: Promise<unknown>): Promise<any> =>
  run.then(
    () => expect.unreachable("git should have failed"),
    (e) => e,
  );

beforeEach(() => {
  // Diagnostics asserted below are git's English ones.
  vi.stubEnv("LC_ALL", "C");
  repo = realpathSync(mkdtempSync(join(tmpdir(), "git-run-")));
  git(["init", "-q"]);
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(repo, { recursive: true, force: true });
});

describe("runGit", () => {
  it("keeps exit code, stdout and stderr of a failed git", async () => {
    const fatal = await failure(runGit(["rev-parse", "--verify", "no-such-ref"], { cwd: repo }));
    expect(fatal.code).toBe(128);
    expect(fatal.stderr.toString("utf-8")).toContain("fatal:");
    expect(gitExitedNonZero(fatal)).toBe(true);
    expect(gitAnsweredNo(fatal)).toBe(false);

    writeFileSync(join(repo, "a.txt"), "one\n");
    const differs = await failure(runGit(["diff", "--no-index", "--", "/dev/null", "a.txt"], { cwd: repo }));
    expect(differs.code).toBe(1);
    expect(differs.stdout.toString("utf-8")).toContain("+one");
    expect(gitExitedNonZero(differs)).toBe(true);
    expect(gitAnsweredNo(differs)).toBe(true);
  });

  it("a timeout is not a non-zero exit", async () => {
    // Waits on stdin, which nobody writes to or closes.
    const e = await failure(runGit(["cat-file", "--batch"], { cwd: repo, timeout: 200 }));
    expect(e.killed).toBe(true);
    expect(gitExitedNonZero(e)).toBe(false);
    expect(gitAnsweredNo(e)).toBe(false);
  });

  it("a killed git that still reports an exit code is not a non-zero exit", () => {
    // git may catch SIGTERM and exit with 128 + 15 by itself.
    expect(gitExitedNonZero({ killed: true, code: 143 })).toBe(false);
  });

  it("ignores an inherited GIT_DIR", async () => {
    const other = join(repo, "other");
    mkdirSync(other);
    git(["init", "-q"], other);
    vi.stubEnv("GIT_DIR", join(other, ".git"));
    const out = await runGit(["rev-parse", "--absolute-git-dir"], { cwd: repo });
    expect(out.toString("utf-8").trim()).toBe(join(repo, ".git"));
  });

  it("returns output larger than 1 MiB", async () => {
    const size = 2 * 1024 * 1024;
    writeFileSync(join(repo, "big.txt"), "x".repeat(size));
    const sha = git(["hash-object", "-w", "big.txt"]).trim();
    expect(await runGit(["cat-file", "blob", sha], { cwd: repo })).toHaveLength(size);
  });
});

describe("git environments", () => {
  it.each(["GIT_GLOB_PATHSPECS", "GIT_NOGLOB_PATHSPECS", "GIT_ICASE_PATHSPECS"])(
    "a read works with %s inherited, and hooks still get it",
    async (name) => {
      vi.stubEnv(name, "1");
      writeFileSync(join(repo, "a.txt"), "one\n");
      const out = await runGit(["ls-files", "-o", "--", "a.txt"], { cwd: repo });
      expect(out.toString("utf-8")).toBe("a.txt\n");
      expect(readEnv()).not.toHaveProperty(name);
      expect(hookEnv()[name]).toBe("1");
    },
  );

  it("hookEnv adds no pathspec or lock settings", () => {
    for (const name of ["LITERAL_PATHSPECS", "GLOB_PATHSPECS", "NOGLOB_PATHSPECS", "ICASE_PATHSPECS", "OPTIONAL_LOCKS"]) {
      vi.stubEnv(`GIT_${name}`, undefined);
    }
    vi.stubEnv("GIT_DIR", "/elsewhere/.git");
    expect(hookEnv()).toEqual(gitSafeEnv());
    expect(hookEnv()).not.toHaveProperty("GIT_LITERAL_PATHSPECS");
    expect(hookEnv()).not.toHaveProperty("GIT_OPTIONAL_LOCKS");
    expect(readEnv()).toEqual({ ...gitSafeEnv(), GIT_LITERAL_PATHSPECS: "1", GIT_OPTIONAL_LOCKS: "0" });
  });
});
