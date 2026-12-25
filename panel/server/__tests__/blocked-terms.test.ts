import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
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

const ACME = { PAVILIO_BLOCKED_TERMS: "acme" };

function stage(path: string, content: string) {
  mkdirSync(join(repo, path, ".."), { recursive: true });
  writeFileSync(join(repo, path), content);
  git(["--literal-pathspecs", "add", "--", path]);
}

/** Put a stand-in for a command first on PATH. */
function stub(name: string, body: string): Record<string, string> {
  const bin = join(sandbox, "bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, name), `#!/usr/bin/env bash\n${body}\n`, { mode: 0o755 });
  return { PATH: `${bin}:${process.env.PATH}` };
}

/** An installed UTF-8 locale; macOS has no C.UTF-8. */
const UTF8 = spawnSync("locale", ["-a"], { encoding: "utf8" }).stdout?.split("\n").find((l) => /\.utf-?8$/i.test(l));

/** The indented `path:line` entries of a report. */
function hits(stderr: string) {
  return stderr.split("\n").filter((l) => l.startsWith("  ")).map((l) => l.slice(2));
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

  it("reports a path with a colon in full and masks it when it holds a term", () => {
    for (const path of ["x:y", "a:1:b.txt", "foo:acme.txt", "acme:foo.txt", "d/s:t", "n\nl:1.txt", "n\nacme:b", "*", ":!b"]) {
      stage(path, "ok\n9:acme:8\nok\nacme");
    }
    git(["commit", "-q", "-m", "topic one:two"]);
    const r = runFull([], ACME);
    expect(r.status).toBe(1);
    const shown = ["x:y", "a:1:b.txt", "d/s:t", "*", ":!b", '"n\\nl:1.txt"', "<blocked path>", "<blocked path>", "<blocked path>"];
    expect(hits(r.stderr).sort()).toEqual(shown.flatMap((p) => [`${p}:2`, `${p}:4`]).sort());
    expect((r.stdout + r.stderr).toLowerCase()).not.toContain("acme");
    // The revision may be any expression, one with colons and slashes included.
    git(["branch", "feat/colon"]);
    commit("later.txt", "clean\n");
    for (const rev of ["HEAD~1", "feat/colon", "HEAD^{/one:two}"]) {
      expect(run(["--rev", rev], ACME), rev).toEqual({ status: 1, stderr: r.stderr });
    }
    // From a subdirectory the paths are relative to it, whatever the user's settings.
    for (const [key, value] of [["color.ui", "always"], ["grep.column", "true"], ["grep.fullName", "true"]]) {
      git(["config", key, value]);
    }
    expect(run([], ACME).stderr).toBe(r.stderr);
    const sub = spawnSync("bash", [SCRIPT], { cwd: join(repo, "d"), env: env(ACME), encoding: "utf8" });
    expect(hits(sub.stderr)).toEqual(["s:t:2", "s:t:4"]);
  });

  it("does not judge a submodule's content, whatever submodule.recurse says", () => {
    const sub = join(sandbox, "sub");
    git(["init", "-q", "-b", "main", sub]);
    writeFileSync(join(sub, "a.txt"), "acme\n");
    git(["-C", sub, "add", "a.txt"]);
    git(["-C", sub, "commit", "-q", "-m", "a"]);
    git(["-c", "protocol.file.allow=always", "submodule", "--quiet", "add", sub, "sub"]);
    git(["commit", "-q", "-m", "add sub"]);
    git(["config", "submodule.recurse", "true"]);
    expect(run([], ACME)).toEqual({ status: 0, stderr: "" });
  });

  it("fails closed when git cannot search the tree", () => {
    const real = spawnSync("bash", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim();
    const path = stub("git", `for a; do [ "$a" = grep ] && exit 128; done\nexec "${real}" "$@"`);
    const r = run([], { ...ACME, ...path });
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("could not check the tracked content");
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

  it("--text reports the matching line numbers", () => {
    const text = "one\ntwo\nACME three\nfour\nfive\nsix\nseven acme\n";
    const r = runFull(["--text"], ACME, text);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/line\(s\) 3, 7\b/);
    expect(r.stderr.match(/\d+/g)).toEqual(["3", "7"]);
    expect((r.stdout + r.stderr).toLowerCase()).not.toContain("acme");
    // A byte that is not UTF-8 must not make grep hide the numbers.
    const latin1 = Buffer.concat([Buffer.from("caf"), Buffer.from([0xe9]), Buffer.from("\nacme\n")]);
    const b = spawnSync("bash", [SCRIPT, "--text"], { cwd: repo, env: env(ACME), encoding: "utf8", input: latin1 });
    expect(b.status).toBe(1);
    expect(b.stderr).toMatch(/line\(s\) 2\b/);
  });

  it.skipIf(!UTF8)("reports the line of a term beside a byte that is not UTF-8", () => {
    const latin1 = Buffer.concat([Buffer.from("ok\ncaf"), Buffer.from([0xe9]), Buffer.from(" acme\n")]);
    const utf8 = { ...ACME, LC_ALL: UTF8! };
    const text = spawnSync("bash", [SCRIPT, "--text"], { cwd: repo, env: env(utf8), encoding: "utf8", input: latin1 });
    expect(text.status).toBe(1);
    expect(text.stderr).toMatch(/line\(s\) 2 /);
    writeFileSync(join(repo, "a.txt"), latin1);
    git(["add", "a.txt"]);
    const r = run(["--staged"], utf8);
    expect(r.status).toBe(1);
    expect(hits(r.stderr)).toEqual(["a.txt:2"]);
  });

  it("fails closed when a helper of the match fails", () => {
    stage("a.txt", "acme\n");
    for (const name of ["cut", "tr"]) {
      const r = run(["--staged"], { ...ACME, ...stub(name, "exit 1") });
      expect(r.status, name).toBe(2);
      expect(r.stderr).toContain("could not read the staged changes");
      rmSync(join(sandbox, "bin"), { recursive: true });
    }
    const text = run(["--text"], { ...ACME, ...stub("cut", "exit 1") }, "acme\n");
    expect(text.status).toBe(2);
    expect(text.stderr).toContain("could not check the text");
    // Only the call that lists the added paths fails.
    rmSync(join(sandbox, "bin"), { recursive: true });
    stage("a.txt", "clean\n");
    stage("acme.txt", "clean\n");
    const real = spawnSync("bash", ["-c", "command -v tr"], { encoding: "utf8" }).stdout.trim();
    const paths = run(["--staged"], { ...ACME, ...stub("tr", `[ "$1" = '\\000' ] || exit 1\nexec "${real}" "$@"`) });
    expect(paths.status).toBe(2);
  });

  it("fails closed when a temp file cannot be opened", () => {
    const tmp = join(sandbox, "tmp");
    const real = (name: string) => spawnSync("bash", ["-c", `command -v ${name}`], { encoding: "utf8" }).stdout.trim();
    // A directory in a file's place: that stops root too.
    const taken = (name: string) => stub("mktemp", `mkdir -p "${tmp}/${name}" && echo "${tmp}"`);
    // The file is gone between the write and the read.
    const gone = (tool: string, name: string) => {
      stub("mktemp", `mkdir "${tmp}" && echo "${tmp}"`);
      return stub(tool, `"${real(tool)}" "$@"; rc=$?; rm -f "${tmp}/${name}"; exit $rc`);
    };
    commit("a.txt", "acme\n");
    stage("b.txt", "acme\n");
    const refuses = (name: string, args: string[], path: Record<string, string>) => {
      const r = run(args, { ...ACME, ...path }, "acme\n");
      expect(r.status, `${args} ${name}: ${r.stderr}`).toBe(2);
      expect(r.stderr).toContain("blocked-terms: could not");
      expect(r.stderr).not.toContain("acme");
      rmSync(join(sandbox, "bin"), { recursive: true });
    };
    refuses("matched", ["--text"], taken("matched"));
    refuses("matched", ["--staged"], taken("matched"));
    refuses("hits", ["--staged"], taken("hits"));
    refuses("added", ["--staged"], gone("awk", "added"));
    refuses("files", [], taken("files"));
    // Only the path holds the term.
    git(["mv", "-f", "b.txt", "acme.txt"]);
    stage("acme.txt", "clean\n");
    refuses("names", ["--staged"], gone("tr", "names"));
  });

  it("masks a path when a rule matches across its newline", () => {
    stage("acme\ncorp", "x acme corp\n");
    stage("corp\n", "x acme corp\n");
    const r = run(["--staged"], { PAVILIO_BLOCKED_TERMS: "acme corp\ncorp $" });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("2 added path(s)");
    expect(hits(r.stderr)).toEqual(["<blocked path>:1", "<blocked path>:1"]);
  });

  it("masks every path when grep fails on the path check", () => {
    const real = spawnSync("bash", ["-c", "command -v grep"], { encoding: "utf8" }).stdout.trim();
    // Only the path check calls grep with `-a -q`.
    const path = stub("grep", `[ "$1 $2" = "-a -q" ] && { cat >/dev/null; exit 2; }\nexec "${real}" "$@"`);
    stage("acme/m.txt", "ok\nacme\n");
    // Masked only because grep fails, so it shows that the stand-in ran.
    stage("b.txt", "acme\n");
    const masked = (args: string[]) => {
      const r = runFull(args, { ...ACME, ...path });
      expect(r.status, r.stderr).toBe(1);
      expect(hits(r.stderr)).toEqual(["<blocked path>:2", "<blocked path>:1"]);
      expect((r.stdout + r.stderr).toLowerCase()).not.toContain("acme");
    };
    masked(["--staged"]);
    git(["commit", "-q", "-m", "add"]);
    masked([]);
  });

  it("--staged reports path:line for added lines in every hunk", () => {
    const lines = Array.from({ length: 40 }, (_, i) => `line ${i + 1}`);
    commit("src/a.ts", `${lines.join("\n")}\n`);
    lines.splice(4, 1); // a deletion first, so old and new numbers differ
    lines[11] = "visit Acme";
    lines.splice(29, 0, "new", "acme again");
    stage("src/a.ts", `${lines.join("\n")}\n`);
    stage("clean.txt", "clean\n");
    const r = runFull(["--staged"], ACME);
    expect(r.status).toBe(1);
    expect(hits(r.stderr)).toEqual(["src/a.ts:12", "src/a.ts:31"]);
    expect(r.stderr).not.toContain("path(s)");
    expect((r.stdout + r.stderr).toLowerCase()).not.toContain("acme");
    // Run from a subdirectory, the whole index is still judged.
    const sub = spawnSync("bash", [SCRIPT, "--staged"], { cwd: join(repo, "src"), env: env(ACME), encoding: "utf8" });
    expect(sub.status).toBe(1);
    expect(sub.stderr).toBe(r.stderr);
  });

  it("--staged names files whose paths need care and masks the ones with a term", () => {
    for (const path of ["a b.txt", "a:1:b.txt", "żółw.txt", 'q"x.txt', "t\tx.txt", "[a]*.txt", "acme/m.txt", "x\tacme.txt"]) {
      stage(path, "ok\nacme");
    }
    const r = run(["--staged"], ACME);
    expect(r.status).toBe(1);
    // Git's own quoting for a quote or a control character.
    expect(hits(r.stderr).sort()).toEqual(
      ["a b.txt:2", "a:1:b.txt:2", "żółw.txt:2", '"q\\"x.txt":2', '"t\\tx.txt":2', "[a]*.txt:2", "<blocked path>:2", "<blocked path>:2"].sort(),
    );
    expect(r.stderr).toContain("2 added path(s)");
    expect(r.stderr.toLowerCase()).not.toContain("acme");
    // The term is judged against the real name, not against git's escapes.
    const tab = run(["--staged"], { PAVILIO_BLOCKED_TERMS: "t[[:blank:]]x\nacme" });
    expect(tab.stderr).not.toContain("t\\tx");
  });

  it("--staged judges an added line that looks like a diff header", () => {
    const body = [
      "++ b/acme.txt",
      "@@ -1,9 +1,9 @@ acme",
      "diff --git a/x b/x",
      "+++ b/other.txt",
      "-- a/x",
      "ok",
      "acme",
    ];
    commit("a.txt", "-- old header\n@@ -1 +1 @@\nend\n");
    stage("a.txt", `${body.join("\n")}\nend\n`);
    const r = run(["--staged"], ACME);
    expect(r.status).toBe(1);
    expect(hits(r.stderr)).toEqual(["a.txt:1", "a.txt:2", "a.txt:7"]);
  });

  it("--staged judges a changed last line without a newline", () => {
    commit("a.txt", "one\nold");
    stage("a.txt", "one\nacme");
    const r = run(["--staged"], ACME);
    expect(r.status).toBe(1);
    expect(hits(r.stderr)).toEqual(["a.txt:2"]);
  });

  it("--staged judges the text after a NUL that git does not take for binary", () => {
    // Git looks for a NUL in the first 8000 bytes only.
    stage("a.txt", `${"filler\n".repeat(1500)}x\0acme\nend\n`);
    // Like the awks that end a line at a NUL.
    const real = spawnSync("bash", ["-c", "command -v awk"], { encoding: "utf8" }).stdout.trim();
    const cut = 'const fs = require("fs"), f = process.argv[1]; fs.writeFileSync(f, fs.readFileSync(f, "latin1").replace(/\\0.*/g, ""), "latin1")';
    const cutting = stub("awk", `for f; do :; done\n[ -f "$f" ] && { "${process.execPath}" -e '${cut}' "$f" || exit 1; }\nexec "${real}" "$@"`);
    for (const path of [{}, cutting]) {
      const r = run(["--staged"], { ...ACME, ...path });
      expect(r.status).toBe(1);
      expect(hits(r.stderr)).toEqual(["a.txt:1501"]);
    }
  });

  it("--staged counts added and renamed paths without showing them", () => {
    commit("old.txt", "some clean content\n");
    stage("acme/new.txt", "clean\n");
    git(["mv", "old.txt", "acme-moved.txt"]);
    const r = runFull(["--staged"], ACME);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("2 added path(s)");
    expect(hits(r.stderr)).toEqual([]);
    expect(r.stderr).not.toContain("new.txt");
    expect(r.stderr).not.toContain("moved");
    expect((r.stdout + r.stderr).toLowerCase()).not.toContain("acme");
  });

  it("--staged ignores unchanged, deleted and unstaged matches", () => {
    const body = "acme one\nkeep a\nkeep b\nkeep c\nkeep d\nacme two\nkeep e\n";
    commit("a.txt", body);
    commit("acme/gone.txt", "acme\n");
    commit("moved.txt", `${body}tail\n`);
    stage("a.txt", body.replace("acme two\n", "").replace("keep a", "changed"));
    git(["rm", "-q", "acme/gone.txt"]);
    // A rename adds a path; the text it carries is already in the tree.
    git(["mv", "moved.txt", "renamed.txt"]);
    writeFileSync(join(repo, "README.md"), "acme\n");
    writeFileSync(join(repo, "acme-untracked.txt"), "acme\n");
    git(["add", "-N", "acme-untracked.txt"]);
    expect(run(["--staged"], ACME)).toEqual({ status: 0, stderr: "" });
    git(["add", "README.md"]);
    const r = run(["--staged"], ACME);
    expect(r.status).toBe(1);
    expect(hits(r.stderr)).toEqual(["README.md:1"]);
  });

  it("--staged skips binary content but judges its path", () => {
    writeFileSync(join(repo, "a.bin"), Buffer.from("\0\0acme\n"));
    git(["add", "a.bin"]);
    expect(run(["--staged"], ACME)).toEqual({ status: 0, stderr: "" });
    renameSync(join(repo, "a.bin"), join(repo, "acme.bin"));
    git(["add", "-A"]);
    const r = run(["--staged"], ACME);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("1 added path(s)");
  });

  it("--staged works before the first commit", () => {
    git(["checkout", "-q", "--orphan", "fresh"]);
    git(["rm", "-q", "-rf", "."]);
    expect(run(["--staged"], ACME)).toEqual({ status: 0, stderr: "" });
    stage("a.txt", "ok\nacme\n");
    const r = run(["--staged"], ACME);
    expect(r.status).toBe(1);
    expect(hits(r.stderr)).toEqual(["a.txt:2"]);
  });

  it("--staged judges everything, without git's own message, when HEAD is unreadable", () => {
    commit("a.txt", "acme\n");
    const head = git(["rev-parse", "HEAD"]);
    const object = join(repo, ".git", "objects", head.slice(0, 2), head.slice(2));
    chmodSync(object, 0o600);
    writeFileSync(object, "broken");
    const r = run(["--staged"], ACME);
    expect(r.status).toBe(1);
    expect(hits(r.stderr)).toEqual(["a.txt:1"]);
    expect(r.stderr.trim().split("\n").filter((l) => !/^(blocked-terms: | {2})/.test(l))).toEqual([]);
  });

  it("--staged is not affected by the user's diff settings", () => {
    const lines = Array.from({ length: 30 }, (_, i) => `line ${i + 1}`);
    commit("d/a b.txt", `${lines.join("\n")}\n`);
    commit("old.txt", `${lines.join("\n")}\nacme\n`);
    commit(".gitattributes", "*.txt diff=custom\n");
    lines[1] = "acme";
    lines[19] = "acme";
    stage("d/a b.txt", `${lines.join("\n")}\n`);
    git(["mv", "old.txt", "new.txt"]);
    const plain = run(["--staged"], ACME);
    expect(plain.status).toBe(1);
    expect(hits(plain.stderr)).toEqual(["d/a b.txt:2", "d/a b.txt:20"]);
    const settings: [string, string][] = [
      ["diff.noprefix", "true"],
      ["diff.mnemonicPrefix", "true"],
      ["diff.srcPrefix", "x/"],
      ["diff.dstPrefix", "y/"],
      ["color.diff", "always"],
      ["color.ui", "always"],
      ["diff.external", "true"],
      ["diff.custom.command", "true"],
      ["diff.custom.textconv", "true"],
      ["diff.renames", "false"],
      ["diff.context", "0"],
      ["diff.context", "50"],
      ["diff.interHunkContext", "50"],
      ["diff.relative", "true"],
      ["core.quotePath", "true"],
    ];
    for (const [key, value] of settings) {
      git(["config", key, value]);
      expect(run(["--staged"], ACME), `${key}=${value}`).toEqual(plain);
      git(["config", "--unset", key]);
    }
    for (const [key, value] of settings) git(["config", key, value]);
    expect(run(["--staged"], { ...ACME, GIT_EXTERNAL_DIFF: "true", GIT_DIFF_OPTS: "--unified=9" })).toEqual(plain);
  });

  it("--staged rejects --text, --rev and a range", () => {
    stage("a.txt", "clean\n");
    for (const extra of [["--text"], ["--rev", "HEAD"], ["HEAD..HEAD"], [""]]) {
      for (const args of [["--staged", ...extra], [...extra, "--staged"]]) {
        const r = run(args, ACME, "clean\n");
        expect(r.status, args.join(" ")).toBe(2);
        expect(r.stderr).toContain("--staged takes no");
      }
    }
    // The other modes take an empty argument as no range.
    expect(run([""], ACME)).toEqual({ status: 0, stderr: "" });
    expect(run(["--text", ""], ACME, "clean\n")).toEqual({ status: 0, stderr: "" });
  });

  it("--staged handles a missing and a malformed list like the other modes", () => {
    stage("a.txt", "acme\n");
    expect(run(["--staged"])).toEqual({ status: 0, stderr: "" });
    const missing = run(["--staged", "--require"]);
    expect(missing.status).toBe(2);
    expect(missing.stderr).toContain("no list configured");
    const bad = runFull(["--staged"], { PAVILIO_BLOCKED_TERMS: "example\\.com\nacme(" });
    expect(bad.status).toBe(2);
    expect(bad.stderr).toContain("invalid");
    expect((bad.stdout + bad.stderr).toLowerCase()).not.toMatch(/acme|example/);
  });

  it("--staged fails closed when git cannot read the index", () => {
    stage("a.txt", "clean\n");
    writeFileSync(join(repo, ".git", "index"), "broken");
    const r = run(["--staged"], ACME);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("could not read the staged changes");
  });

  it("never prints the matched term in any mode", () => {
    const base = git(["rev-parse", "HEAD"]);
    commit("acme/d.txt", "acme\n", "acme commit");
    const head = git(["rev-parse", "HEAD"]);
    stage("acme/e.txt", "acme\n");
    const terms = { PAVILIO_BLOCKED_TERMS: "acme" };
    for (const r of [
      runFull([], terms),
      runFull([`${base}..HEAD`], terms),
      runFull(["--rev", head], terms),
      runFull(["--text"], terms, "acme\n"),
      runFull(["--staged"], terms),
    ]) {
      expect(r.status).toBe(1);
      expect(r.stdout.toLowerCase()).not.toContain("acme");
      expect(r.stderr.toLowerCase()).not.toContain("acme");
    }
  });
});
