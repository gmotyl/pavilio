import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";

/**
 * panel/.husky/pre-commit and commit-msg — a blocked term is refused when the
 * commit is made.
 *
 * Each case drives a real `git commit` in a sandbox repository with the real
 * hooks, run the way husky runs them (`sh -e`), and the real blocked-terms
 * script. The list is a temp file with a neutral term (`acme`).
 */

const ROOT = resolve(__dirname, "../../..");
const PRE_COMMIT = "panel/.husky/pre-commit";
const COMMIT_MSG = "panel/.husky/commit-msg";
const BLOCKED_TERMS = "scripts/git-hooks/blocked-terms";

let sandbox: string;
let repo: string;

function env(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  // Git exports GIT_DIR, GIT_INDEX_FILE and more into hooks; inherited, they
  // would point every fixture git call at the real repository.
  const base = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_") && !k.startsWith("PAVILIO_BLOCKED_TERMS")),
  );
  return {
    ...base,
    HOME: join(sandbox, "home"),
    XDG_CONFIG_HOME: join(sandbox, "config"),
    GIT_CONFIG_GLOBAL: join(sandbox, "gitconfig"),
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "t",
    GIT_AUTHOR_EMAIL: "t@example.com",
    GIT_COMMITTER_NAME: "t",
    GIT_COMMITTER_EMAIL: "t@example.com",
    GIT_EDITOR: "true",
    PAVILIO_BLOCKED_TERMS_FILE: join(sandbox, "terms"),
    ...extra,
  };
}

function git(args: string[], cwd = repo) {
  const r = spawnSync("git", args, { cwd, env: env(), encoding: "utf8" });
  expect(r.status, `git ${args.join(" ")}: ${r.stderr}`).toBe(0);
  return r.stdout.trim();
}

function write(path: string, content: string, cwd = repo) {
  mkdirSync(dirname(join(cwd, path)), { recursive: true });
  writeFileSync(join(cwd, path), content);
}

function stage(path: string, content: string, cwd = repo) {
  write(path, content, cwd);
  git(["add", "--", path], cwd);
}

/** A commit with the hooks enabled; `args` go before and after `commit`. */
function commit(args: string[], opts: { cwd?: string; config?: string[]; extra?: Record<string, string> } = {}) {
  const config = (opts.config ?? []).flatMap((c) => ["-c", c]);
  const cwd = opts.cwd ?? repo;
  const head = () => git(["rev-parse", "HEAD"], cwd);
  const before = head();
  const r = spawnSync("git", [...config, "commit", ...args], { cwd, env: env(opts.extra), encoding: "utf8" });
  return { status: r.status, output: `${r.stdout}${r.stderr}`, moved: head() !== before };
}

function expectRefused(r: ReturnType<typeof commit>) {
  expect(r.status, r.output).not.toBe(0);
  expect(r.moved).toBe(false);
  expect(r.output.toLowerCase()).not.toContain("acme");
}

function expectMade(r: ReturnType<typeof commit>) {
  expect(r.status, r.output).toBe(0);
  expect(r.moved).toBe(true);
  expect(r.output).not.toMatch(/blocked-terms|pre-commit|commit-msg/);
}

/** An editor that puts `text` above what git wrote into the message file. */
function editor(text: string): Record<string, string> {
  writeFileSync(join(sandbox, "typed"), text);
  writeFileSync(join(sandbox, "editor"), '#!/bin/sh\ncat "$TYPED" "$1" > "$TYPED.new" && cat "$TYPED.new" > "$1"\n');
  chmodSync(join(sandbox, "editor"), 0o755);
  // Quoted: git runs it as a shell command, and the path holds a space.
  return { GIT_EDITOR: `"${join(sandbox, "editor")}"`, TYPED: join(sandbox, "typed") };
}

/** Installs a hook as husky does: its wrapper runs the hook with `sh -e`. */
function install(file: string) {
  const hook = join(repo, ".git", "hooks", basename(file));
  writeFileSync(hook, `#!/bin/sh\nsh -e ${file} "$@"\n`);
  chmodSync(hook, 0o755);
}

/** The message file that the output names. */
function namedFile(output: string) {
  const path = output.match(/still in (.+)$/m)?.[1] ?? "";
  expect(isAbsolute(path), output).toBe(true);
  return path;
}

beforeEach(() => {
  // realpath: macOS's tmpdir is a symlink, and the hook prints the real path.
  sandbox = realpathSync(mkdtempSync(join(tmpdir(), "commit hooks-")));
  repo = join(sandbox, "repo");
  mkdirSync(join(sandbox, "home"));
  mkdirSync(repo);
  writeFileSync(join(sandbox, "terms"), "acme\n");
  git(["init", "-q", "-b", "main"]);
  // Tracked, as in a pavilio clone, so a linked worktree has them too.
  for (const file of [PRE_COMMIT, COMMIT_MSG, BLOCKED_TERMS]) {
    mkdirSync(dirname(join(repo, file)), { recursive: true });
    copyFileSync(join(ROOT, file), join(repo, file));
  }
  write("README.md", "hello\n");
  git(["add", "."]);
  git(["commit", "-q", "-m", "start"]);
  mkdirSync(join(repo, ".git", "hooks"), { recursive: true });
  for (const file of [PRE_COMMIT, COMMIT_MSG]) install(file);
});

afterEach(() => {
  rmSync(sandbox, { recursive: true, force: true });
});

describe("commit hooks", () => {
  it("are executable in git", () => {
    const files = [PRE_COMMIT, COMMIT_MSG];
    const modes = git(["ls-files", "-s", "--", ...files], ROOT).split("\n").map((l) => l.split(" ")[0]);
    expect(modes).toEqual(["100755", "100755"]);
  });

  it("refuses a staged line with a term", () => {
    stage("src/a.ts", "ok\nvisit Acme\n");
    const r = commit(["-m", "add a"]);
    expectRefused(r);
    expect(r.output).toContain("src/a.ts:2");
    expect(r.output).toMatch(/pre-commit: rename the term.* commit again/);
    stage("src/a.ts", "ok\nvisit example\n");
    expectMade(commit(["-m", "add a"]));
  });

  it("refuses an added path with a term", () => {
    stage("acme/a.ts", "clean\n");
    const added = commit(["-m", "add a"]);
    expectRefused(added);
    expect(added.output).toContain("1 added path(s)");
    expect(added.output).toMatch(/pre-commit: rename the term.* commit again/);
    git(["rm", "-q", "-f", "acme/a.ts"]);
    git(["mv", "README.md", "acme.md"]);
    expectRefused(commit(["-m", "move it"]));
  });

  it("refuses a message with a term and names the file that keeps it", () => {
    stage("sub/a.ts", "clean\n");
    // From a subdirectory: the path must work from there as well.
    const r = commit(["-m", "add a", "-m", "for Acme"], { cwd: join(repo, "sub") });
    expectRefused(r);
    expect(r.output).toMatch(/line\(s\) 3 /);
    expect(r.output).toMatch(/commit-msg: rename the term.* commit again/);
    expect(namedFile(r.output)).toBe(join(repo, ".git", "COMMIT_EDITMSG"));
    expect(readFileSync(namedFile(r.output), "utf8")).toBe("add a\n\nfor Acme\n");

    // The number counts the lines of that file, comments and blank lines included.
    const typed = commit([], { extra: editor("add a\n\n\n# a note\n#\nfor Acme\n") });
    expectRefused(typed);
    expect(typed.output).toMatch(/line\(s\) 6 /);
    expect(readFileSync(namedFile(typed.output), "utf8").split("\n")[5]).toBe("for Acme");
  });

  it("does not print a message file path that holds a term", () => {
    git(["worktree", "add", "-q", "-b", "side", join(sandbox, "acme-side")]);
    const side = join(sandbox, "acme-side");
    stage("a.ts", "clean\n", side);
    const r = commit(["-m", "for acme"], { cwd: side });
    expectRefused(r);
    expect(r.output).toContain("git rev-parse --git-path COMMIT_EDITMSG");
  });

  it("ignores template comments and the diff below the scissors line", () => {
    git(["checkout", "-q", "-b", "acme-topic"]);
    stage("a.ts", "acme\n");
    git(["commit", "-q", "--no-verify", "-m", "old"]);
    // The branch name is in the template, the removed line in the -v diff.
    const edits: [string, string[], string[]][] = [
      ["default", [], []],
      ["-v", ["-v"], []],
      ["scissors", ["--cleanup=scissors"], []],
      [";", ["-v"], ["core.commentChar=;"]],
      ["regex char", ["-v"], ["core.commentChar=*"]],
      ["auto", ["-v"], ["core.commentChar=auto"]],
    ];
    // Before 2.45 git ignores a comment string of several characters.
    const version = git(["version"]).match(/(\d+)\.(\d+)/)!.slice(1).map(Number);
    if (version[0] > 2 || version[1] >= 45) edits.push(["string", ["-v"], ["core.commentString=\\."]]);
    for (const [name, args, config] of edits) {
      git(["reset", "-q", "--hard", "acme-topic"]);
      stage("a.ts", `${name}\n`);
      const made = commit(args, { config, extra: editor(`tidy ${name}\n`) });
      expect(made.status, `${name}: ${made.output}`).toBe(0);
      expect(git(["log", "-1", "--format=%s"])).toBe(`tidy ${name}`);
      git(["reset", "-q", "--hard", "HEAD~1"]);
      stage("a.ts", `${name}\n`);
      const refused = commit(args, { config, extra: editor("tidy\n\nfor acme\n") });
      expect(refused.status, name).not.toBe(0);
      expect(refused.moved).toBe(false);
      expect(refused.output, name).toMatch(/line\(s\) 3 /);
    }
  });

  it("judges a # line when an automatic comment character makes it text", () => {
    git(["checkout", "-q", "-b", "acme-topic"]);
    git(["config", "core.commentChar", "auto"]);
    git(["commit", "-q", "--no-verify", "--allow-empty", "-m", "# heading"]);
    // Git now comments its template with another character.
    stage("a.ts", "clean\n");
    const clean = commit(["--amend"]);
    expect(clean.status, clean.output).toBe(0);
    expect(git(["log", "-1", "--format=%s"])).toBe("# heading");
    const r = commit(["--amend"], { extra: editor("# for acme\n") });
    expect(r.status).not.toBe(0);
    expect(r.output).toMatch(/line\(s\) 1 /);
  });

  it("takes the automatic comment character only from text git wrote", () => {
    const auto = ["core.commentChar=auto"];
    const noStatus = [...auto, "commit.status=false"];
    git(["checkout", "-q", "-b", "acme-topic"]);
    stage("a.ts", "clean\n");
    // Without a template nothing shows the character, and git keeps the line.
    const typed = commit([], { config: noStatus, extra: editor("add a\n\n; acme\n") });
    expect(typed.status).not.toBe(0);
    expect(typed.output).toMatch(/line\(s\) 3 /);
    expect(commit([], { config: noStatus, extra: editor("add a\n\n; note\n") }).status).toBe(0);
    expect(git(["log", "-1", "--format=%B"])).toBe("add a\n\n; note");

    // The branch name in the template does not count, whatever the status lists.
    const passes = (name: string, args: string[], config: string[] = []) => {
      const r = commit(args, { config: [...auto, ...config], extra: editor(`tidy ${name}\n`) });
      expect(r.status, `${name}: ${r.output}`).toBe(0);
    };
    stage("b.ts", "clean\n");
    passes("plain", []);
    write("c.ts", "clean\n");
    passes("amend, untracked", ["--amend"]);
    write("b.ts", "still clean\n");
    passes("-a", ["-a"]);
    git(["checkout", "-q", "-b", "side", "HEAD~1"]);
    git(["commit", "-q", "--no-verify", "--allow-empty", "-m", "side"]);
    git(["checkout", "-q", "acme-topic"]);
    git(["merge", "-q", "--no-ff", "--no-commit", "-m", "join", "side"]);
    stage("d.ts", "clean\n");
    passes("merge", []);

    // These end the status in text instead of the character alone.
    stage("e.ts", "clean\n");
    passes("-uno", ["-uno"]);
    stage("f.ts", "clean\n");
    passes("showUntrackedFiles", [], ["status.showUntrackedFiles=no"]);
    write("f.ts", "stashed\n");
    git(["stash", "-q"]);
    stage("g.ts", "clean\n");
    passes("showStash", [], ["status.showStash=true"]);

    // Here git writes a scissors line, and that alone shows the character.
    stage("h.ts", "clean\n");
    passes("scissors", ["--cleanup=scissors"]);
  });

  it("goes on below a scissors line that git did not write", () => {
    const dashes = "------------------------ >8 ------------------------";
    stage("a.ts", "clean\n");
    for (const [char, args, config] of [
      ["#", [], []],
      ["#", ["-v"], []],
      ["#", [], ["core.commentChar=auto"]],
      ["#", ["-v"], ["core.commentChar=auto"]],
      [";", [], ["core.commentChar=;"]],
    ] as [string, string[], string[]][]) {
      const r = commit(args, { config, extra: editor(`add a\n\n${char} ${dashes}\nfor acme\n`) });
      expectRefused(r);
      expect(r.output).toMatch(/line\(s\) 4 /);
    }
    // Text in between ends it: a later comment does not make it git's own.
    const later = commit([], { extra: editor(`add a\n\n# ${dashes}\nmore\n# note\nfor acme\n`) });
    expectRefused(later);
    expect(later.output).toMatch(/line\(s\) 6 /);
    // Nor does it decide the automatic character: git uses # here and records line 5.
    const other = commit([], {
      config: ["core.commentChar=auto"],
      extra: editor(`add a\n\n; ${dashes}\nmore\n; acme\n`),
    });
    expectRefused(other);
    expect(other.output).toMatch(/line\(s\) 5 /);
    // To git it is a comment, and it records the text below.
    expectMade(commit([], { extra: editor(`add a\n\n# ${dashes}\nmore\n`) }));
    expect(git(["log", "-1", "--format=%B"])).toBe("add a\n\nmore");
  });

  it("does not take dashes inside a line for the scissors line", () => {
    const dashes = "------------------------ >8 ------------------------";
    stage("a.ts", "clean\n");
    for (const line of [dashes, `x # ${dashes}`, `# ${dashes} x`]) {
      const r = commit([], { extra: editor(`add a\n\n${line}\nfor acme\n`) });
      expectRefused(r);
      expect(r.output).toMatch(/line\(s\) 4 /);
    }
  });

  it("judges a line that holds the comment character but does not start with it", () => {
    stage("a.ts", "clean\n");
    for (const line of ["see # acme", "  # acme"]) {
      const r = commit([], { extra: editor(`add a\n\n${line}\n`) });
      expectRefused(r);
      expect(r.output, line).toMatch(/line\(s\) 3 /);
    }
  });

  it("judges comment lines and text below the scissors line when no editor is used", () => {
    const scissors = "# ------------------------ >8 ------------------------";
    stage("a.ts", "clean\n");
    write(".git/msg", `add a\n\n${scissors}\nfor acme\n`);
    for (const config of [[], ["core.commentChar=auto"]]) {
      for (const [line, args] of [
        [3, ["-m", "add a\n\n# acme"]],
        [4, ["-m", `add a\n\n${scissors}\nfor acme`]],
        [4, ["-F", ".git/msg"]],
      ] as [number, string[]][]) {
        const r = commit(args, { config });
        expectRefused(r);
        expect(r.output).toContain(`line(s) ${line} `);
      }
    }
    expectMade(commit(["-m", `add a\n\n# note\n${scissors}\nmore`]));
    // Git records those lines, which is why they are judged.
    expect(git(["log", "-1", "--format=%B"])).toBe(`add a\n\n# note\n${scissors}\nmore`);
    stage("a.ts", "still clean\n");
    write(".git/msg", "change a\n\n# note\n");
    expectMade(commit(["-F", ".git/msg"]));
  });

  it("refuses the message file of a refused -v commit when it is reused with -F", () => {
    stage("a.ts", "acme\n");
    git(["commit", "-q", "--no-verify", "-m", "old"]);
    stage("a.ts", "clean\n");
    const typed = commit(["-v"], { extra: editor("tidy\n\nfor acme\n") });
    expect(typed.status).not.toBe(0);
    const file = namedFile(typed.output);
    // The typed line is fixed; the removed line in the diff still holds the term.
    writeFileSync(file, readFileSync(file, "utf8").replace("for acme", "for example"));
    const reused = commit(["-F", file]);
    expectRefused(reused);
    expect(reused.output).toContain("commit-msg: rename the term");
  });

  it("refuses a message it cannot read or strip", () => {
    const hook = (file: string, extra: Record<string, string> = {}) => {
      const r = spawnSync("sh", ["-e", COMMIT_MSG, file], { cwd: repo, env: env(extra), encoding: "utf8" });
      return { status: r.status, output: `${r.stdout}${r.stderr}` };
    };
    write(".git/msg", "clean\n");
    expect(hook(".git/msg")).toEqual({ status: 0, output: "" });
    expect(hook(".git/none").status).toBe(1);
    const bin = join(sandbox, "bin");
    for (const tool of ["awk", "git"]) {
      rmSync(bin, { recursive: true, force: true });
      mkdirSync(bin);
      writeFileSync(join(bin, tool), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
      const r = hook(".git/msg", { PATH: `${bin}:${process.env.PATH}` });
      expect(r.status, tool).toBe(1);
      expect(r.output, tool).toContain("commit-msg: the check for blocked terms could not run");
    }
  });

  it("judges what will be committed: plain, -a and a single path", () => {
    write("README.md", "acme\n");
    stage("a.ts", "clean\n");
    expectMade(commit(["-m", "add a"]));
    const all = commit(["-a", "-m", "all"]);
    expectRefused(all);
    expect(all.output).toContain("README.md:1");

    git(["add", "README.md"]);
    write("a.ts", "still clean\n");
    expectMade(commit(["-m", "one path", "a.ts"]));
    expectRefused(commit(["-m", "the rest"]));
  });

  it("amend is refused when it adds a term and passes when it removes one", () => {
    stage("a.ts", "ok\n");
    expectMade(commit(["-m", "add a"]));
    stage("a.ts", "ok\nacme\n");
    expectRefused(commit(["--amend", "--no-edit"]));
    git(["commit", "-q", "--no-verify", "--amend", "--no-edit"]);
    stage("a.ts", "ok\n");
    expectMade(commit(["--amend", "--no-edit"]));
  });

  it("judges the index of a linked worktree", () => {
    const side = join(sandbox, "side");
    git(["worktree", "add", "-q", "-b", "side", side]);
    // A term staged in the main worktree does not count in the linked one.
    stage("main.ts", "acme\n");
    stage("a.ts", "clean\n", side);
    expectMade(commit(["-m", "add a"], { cwd: side }));
    stage("b.ts", "acme\n", side);
    const r = commit(["-m", "add b"], { cwd: side });
    expectRefused(r);
    expect(r.output).toContain("b.ts:1");
    expect(r.output).not.toContain("main.ts");

    stage("b.ts", "clean\n", side);
    const message = commit(["-m", "for acme"], { cwd: side });
    expectRefused(message);
    expect(readFileSync(namedFile(message.output), "utf8")).toBe("for acme\n");
  });

  it("passes silently without a list", () => {
    rmSync(join(sandbox, "terms"));
    stage("a.ts", "acme\n");
    const r = commit(["-q", "-m", "for acme"]);
    expect(r).toEqual({ status: 0, output: "", moved: true });
  });

  it("refuses on an invalid list without blaming the content", () => {
    writeFileSync(join(sandbox, "terms"), "example\nacme(\n");
    stage("a.ts", "clean\n");
    // Each hook alone, so that the other one cannot refuse in its place.
    for (const file of [PRE_COMMIT, COMMIT_MSG]) {
      rmSync(join(repo, ".git", "hooks"), { recursive: true });
      mkdirSync(join(repo, ".git", "hooks"));
      install(file);
      const r = commit(["-m", "add a"]);
      expectRefused(r);
      expect(r.output).toContain("the list has an invalid pattern");
      expect(r.output).toContain(`${basename(file)}: the check for blocked terms could not run`);
      expect(r.output).not.toContain("rename the term");
      expect(r.output).not.toContain("example");
    }
  });
});
