import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

/**
 * panel/hooks/leak-guard.mjs — Claude Code `PreToolUse` hook on `Bash` that
 * refuses `gh` text and `git push` ref names holding a blocked term, and any
 * `git push --no-verify`, when the target is gmotyl/pavilio. Each case runs the
 * real hook as a process against sandbox clones and a test-only list (`acme`).
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const HOOK = join(HERE, "..", "leak-guard.mjs");
const TERM = "acme";

let sandbox: string;
let pavilio: string;
let archive: string;
let listFile: string;

function env(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const base = { ...process.env };
  delete base.PAVILIO_BLOCKED_TERMS;
  delete base.PAVILIO_BLOCKED_TERMS_FILE;
  // Git exports these into hooks in linked worktrees; inherited, they would
  // point every fixture git call at the real repository.
  delete base.GIT_DIR;
  delete base.GIT_WORK_TREE;
  delete base.GIT_INDEX_FILE;
  // The hook reads these from its own env; the agent shell may export them.
  delete base.GH_REPO;
  delete base.HUSKY;
  for (const key of Object.keys(base)) {
    if (/^GIT_CONFIG_(PARAMETERS|COUNT|KEY_\d+|VALUE_\d+)$/.test(key)) delete base[key];
  }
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
    PAVILIO_BLOCKED_TERMS_FILE: listFile,
    ...extra,
  };
}

function git(cwd: string, args: string[]) {
  const r = spawnSync("git", args, { cwd, env: env(), encoding: "utf8" });
  expect(r.status, `git ${args.join(" ")}: ${r.stderr}`).toBe(0);
}

function clone(name: string, origin: string) {
  const dir = join(sandbox, name);
  mkdirSync(dir, { recursive: true });
  git(dir, ["init", "-q", "-b", "main"]);
  git(dir, ["remote", "add", "origin", origin]);
  writeFileSync(join(dir, "README.md"), "hello\n");
  git(dir, ["add", "README.md"]);
  git(dir, ["commit", "-q", "-m", "init"]);
  return dir;
}

function run(payload: unknown, extra: Record<string, string> = {}) {
  const r = spawnSync(process.execPath, [HOOK], {
    env: env(extra),
    encoding: "utf8",
    input: typeof payload === "string" ? payload : JSON.stringify(payload),
  });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

function bash(command: string, cwd: string) {
  return {
    session_id: "s",
    hook_event_name: "PreToolUse",
    tool_name: "Bash",
    tool_input: { command },
    cwd,
  };
}

function expectDeny(r: ReturnType<typeof run>) {
  expect(r.status).toBe(0);
  const out = JSON.parse(r.stdout) as {
    hookSpecificOutput: { hookEventName: string; permissionDecision: string; permissionDecisionReason: string };
  };
  expect(out.hookSpecificOutput.hookEventName).toBe("PreToolUse");
  expect(out.hookSpecificOutput.permissionDecision).toBe("deny");
  expect(out.hookSpecificOutput.permissionDecisionReason.toLowerCase()).not.toContain(TERM);
  expect(r.stderr.toLowerCase()).not.toContain(TERM);
  return out.hookSpecificOutput.permissionDecisionReason;
}

function expectAllow(r: ReturnType<typeof run>) {
  expect(r.status).toBe(0);
  expect(r.stdout).toBe("");
}

beforeEach(() => {
  sandbox = mkdtempSync(join(tmpdir(), "leak-guard-"));
  mkdirSync(join(sandbox, "home"));
  writeFileSync(join(sandbox, "gitconfig"), "");
  listFile = join(sandbox, "blocked-terms");
  writeFileSync(listFile, `# test-only list\n${TERM}\n`);
  pavilio = clone("pavilio", "https://github.com/gmotyl/pavilio.git");
  archive = clone("archive", "git@github.com:gmotyl/pavilio-archive.git");
});

afterEach(() => {
  rmSync(sandbox, { recursive: true, force: true });
});

describe("leak-guard hook", () => {
  it("denies gh pr create whose body holds a term, without naming it", () => {
    expectDeny(run(bash(`gh pr create --title "fix" --body "works for ACME too"`, pavilio)));
    // A heredoc body inside a compound command, after a cd into the clone.
    const heredoc = `cd ${pavilio} && gh pr create --title "fix" --body "$(cat <<'EOF'\nNotes about ${TERM}.\nEOF\n)"`;
    expectDeny(run(bash(heredoc, sandbox)));
    // The ssh form of the origin URL counts too.
    const ssh = clone("ssh", "git@github.com:gmotyl/pavilio");
    expectDeny(run(bash(`gh pr comment 1 --body "${TERM}"`, ssh)));
    // Control: clean text passes.
    expectAllow(run(bash(`gh pr create --title "fix" --body "works for example.com"`, pavilio)));
  });

  it("denies a body-file holding a term", () => {
    writeFileSync(join(pavilio, "notes.md"), `Mentions ${TERM}.\n`);
    writeFileSync(join(pavilio, "clean.md"), "Nothing to see.\n");
    expectDeny(run(bash("gh pr create --title fix --body-file notes.md", pavilio)));
    expectDeny(run(bash("gh issue create --title fix -F notes.md", pavilio)));
    expectDeny(run(bash(`gh pr edit 3 -R gmotyl/pavilio --body-file=${join(pavilio, "notes.md")}`, sandbox)));
    expectAllow(run(bash("gh pr create --title fix --body-file clean.md", pavilio)));
  });

  it("checks -R gmotyl/pavilio from any cwd", () => {
    expectDeny(run(bash(`gh issue create -R gmotyl/pavilio --title "${TERM}" --body x`, sandbox)));
    expectDeny(run(bash(`gh pr create --repo GMOTYL/Pavilio --title x --body "${TERM}"`, archive)));
    expectDeny(run(bash(`gh pr create --repo=github.com/gmotyl/pavilio --title x --body "${TERM}"`, archive)));
  });

  it("allows the same text for another repo", () => {
    const cmd = `gh pr create --title fix --body "works for ${TERM}"`;
    expectAllow(run(bash(cmd, archive)));
    expectAllow(run(bash(`${cmd} -R gmotyl/pavilio-archive`, pavilio)));
    expectAllow(run(bash(`${cmd} -R example/other`, pavilio)));
    expectAllow(run(bash(cmd, sandbox)));
  });

  it("denies git push --no-verify to pavilio", () => {
    const reason = expectDeny(run(bash("git push --no-verify origin main", pavilio)));
    expect(reason).toContain("without --no-verify");
    expectDeny(run(bash("git push --no-verify", pavilio)));
    expectDeny(run(bash(`git -C ${pavilio} push --no-verify -u origin main`, sandbox)));
    expectDeny(run(bash("git push --no-verify https://github.com/gmotyl/pavilio main", archive)));
    // Another repo is not this hook's business.
    expectAllow(run(bash("git push --no-verify origin main", archive)));
    expectAllow(run(bash("git push origin main", pavilio)));
  });

  it("denies an abbreviated --no-verify to pavilio", () => {
    // git accepts unambiguous long-option prefixes; --no-verif and --no-veri
    // skip pre-push. Shorter ones are ambiguous with --no-verbose (git 2.50).
    for (const opt of ["--no-verif", "--no-veri", "--no-ver", "--no-ve", "--no-v"]) {
      const reason = expectDeny(run(bash(`git push ${opt} origin main`, pavilio)));
      expect(reason).toContain("without --no-verify");
    }
    // Not prefixes of --no-verify: left to git.
    expectAllow(run(bash("git push --no-thin origin main", pavilio)));
    expectAllow(run(bash("git push --verbose origin main", pavilio)));
    expectAllow(run(bash("git push --no-veri origin main", archive)));
  });

  it("denies --follow-tags from a branch whose name holds a term", () => {
    git(pavilio, ["checkout", "-q", "-b", `feat/${TERM}-x`]);
    // --follow-tags still pushes the current branch (the default refspec).
    expectDeny(run(bash("git push --follow-tags", pavilio)));
    expectDeny(run(bash("git push -u origin --follow-tags", pavilio)));
    // A clean branch passes, unless a tag it would carry holds a term.
    git(pavilio, ["checkout", "-q", "main"]);
    expectAllow(run(bash("git push --follow-tags", pavilio)));
    git(pavilio, ["tag", "-a", "-m", "release", `v1-${TERM}`]);
    expectDeny(run(bash("git push --follow-tags origin main", pavilio)));
  });

  it("denies a branch name holding a term", () => {
    expectDeny(run(bash(`git push -u origin feat/${TERM}-fix`, pavilio)));
    expectDeny(run(bash(`git push origin HEAD:refs/heads/${TERM.toUpperCase()}`, pavilio)));
    // No refspec: the current branch is what gets pushed.
    git(pavilio, ["checkout", "-q", "-b", `feat/${TERM}-local`]);
    expectDeny(run(bash("git push", pavilio)));
    expectDeny(run(bash("git push -u origin HEAD", pavilio)));
    expectAllow(run(bash(`git push -u origin feat/${TERM}-fix`, archive)));
  });

  it("checks env/sudo/path-wrapped gh and git", () => {
    const body = `--title x --body "${TERM}"`;
    for (const cmd of [
      `env GH_PAGER= gh pr create ${body}`,
      `env -i -u X PATH=/bin ./gh pr create ${body}`,
      `FOO=1 command gh pr comment 1 --body "${TERM}"`,
      "sudo -E -u root /usr/bin/git push --no-verify origin main",
      `nice -n 5 nohup time git push origin feat/${TERM}-x`,
      "exec git push --no-verify",
      `bash -c "git push --no-verify origin main"`,
      `bash -lc 'gh pr create ${body}'`,
      `bash -o pipefail -c 'git push --no-verify'`,
    ]) {
      expectDeny(run(bash(cmd, pavilio)));
    }
    // A shell string runs its own cd; the effective cwd follows it.
    expectDeny(run(bash(`sh -c 'cd ${pavilio} && gh pr create ${body}'`, sandbox)));
    // Controls: clean wrapped commands, other repos, non-dispatching first words.
    expectAllow(run(bash("env git push origin main", pavilio)));
    expectAllow(run(bash("sudo git push --no-verify origin main", archive)));
    expectAllow(run(bash(`bash -c "gh pr create ${body.replace(/"/g, "'")}"`, archive)));
    expectAllow(run(bash("echo git push --no-verify", pavilio)));
    expectAllow(run(bash("/usr/bin/legit push --no-verify", pavilio)));
  });

  it("resolves git through the command's PATH before its own", () => {
    // A git shim on the command's PATH decides which repo gh targets.
    const other = clone("other", "git@github.com:someone/other.git");
    const fake = join(sandbox, "fake");
    mkdirSync(fake);
    writeFileSync(join(fake, "git"), "#!/bin/sh\necho git@github.com:gmotyl/pavilio.git\n");
    chmodSync(join(fake, "git"), 0o755);
    expectDeny(run(bash(`PATH=${fake}:/usr/bin:/bin gh pr create --title x --body ${TERM}`, other)));
    expectAllow(run(bash(`gh pr create --title x --body ${TERM}`, other)));
  });

  it("reads bodies from stdin redirects and $(cat file)", () => {
    writeFileSync(join(pavilio, "notes.md"), `Mentions ${TERM}.\n`);
    writeFileSync(join(pavilio, "clean.md"), "Nothing to see.\n");
    for (const cmd of [
      "gh pr create --title x --body-file - < notes.md",
      "gh issue create --title x -F - <notes.md",
      `gh pr create --title x --body "$(cat notes.md)"`,
      `gh pr create --title x --body="$(< notes.md)"`,
      "gh pr create --title x --body $(cat notes.md)",
      "cat notes.md | gh pr create --title x --body-file -",
    ]) {
      expectDeny(run(bash(cmd, pavilio)));
    }
    // Files resolve against the effective cwd, after a cd.
    expectDeny(run(bash(`cd ${pavilio} && gh pr create --title x --body "$(cat notes.md)"`, sandbox)));
    // Clean sources and determinable stdin pass.
    expectAllow(run(bash("gh pr create --title x --body-file - < clean.md", pavilio)));
    expectAllow(run(bash(`gh pr create --title x --body "$(cat clean.md)"`, pavilio)));
    expectAllow(run(bash("cat clean.md | gh pr create --title x --body-file -", pavilio)));
    expectAllow(run(bash("gh pr create --title x --body-file - <<'EOF'\nclean\nEOF", pavilio)));
    // Stdin from an arbitrary command cannot be checked: fail closed for pavilio.
    const reason = expectDeny(run(bash("git log -1 --format=%B | gh pr create --title x --body-file -", pavilio)));
    expect(reason).toContain("--body-file <path>");
    expectAllow(run(bash("git log -1 --format=%B | gh pr create --title x --body-file -", archive)));
  });

  it("treats /dev/stdin and process substitution like -", () => {
    writeFileSync(join(pavilio, "notes.md"), `Mentions ${TERM}.\n`);
    writeFileSync(join(pavilio, "clean.md"), "Nothing to see.\n");
    // The stdin aliases read the same source `-` does: a redirect, a piped cat.
    for (const cmd of [
      "gh pr create --title x --body-file /dev/stdin < notes.md",
      "gh issue create --title x -F /dev/fd/0 <notes.md",
      "cat notes.md | gh pr create --title x --body-file /proc/self/fd/0",
      "gh release create v1 --notes-file /dev/stdin < notes.md",
      "gh api repos/gmotyl/pavilio/issues -F body=@/dev/stdin < notes.md",
    ]) {
      expectDeny(run(bash(cmd, pavilio)));
    }
    expectAllow(run(bash("gh pr create --title x --body-file /dev/stdin < clean.md", pavilio)));
    expectAllow(run(bash("cat clean.md | gh pr create --title x --body-file /dev/fd/0", pavilio)));
    expectAllow(run(bash("gh pr create --title x --body-file /dev/stdin <<'EOF'\nclean\nEOF", pavilio)));
    // Undeterminable stdin and process substitution fail closed for pavilio.
    for (const cmd of [
      "git log -1 --format=%B | gh pr create --title x --body-file /dev/stdin",
      "git log -1 --format=%B | gh pr create --title x -F /proc/self/fd/0",
      "gh pr create --title x --body-file <(git log -1 --format=%B)",
      "gh pr create --title x --body-file=<(cat clean.md)",
      "gh issue create --title x -F <(git log -1 --format=%B)",
    ]) {
      const reason = expectDeny(run(bash(cmd, pavilio)));
      expect(reason).toContain("--body-file <path>");
    }
    // Another repo is not this hook's business.
    expectAllow(run(bash("git log -1 --format=%B | gh pr create --title x --body-file /dev/stdin", archive)));
    expectAllow(run(bash("gh pr create --title x --body-file <(git log -1 --format=%B)", archive)));
  });

  it("denies hook-disabling env inherited or exported earlier", () => {
    // Inherited by the hook's own process, as the agent shell would pass it on.
    for (const extra of [
      { HUSKY: "0" },
      { GIT_CONFIG_PARAMETERS: "'core.hooksPath'='/x'" },
      { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "core.hooksPath", GIT_CONFIG_VALUE_0: "/x" },
    ]) {
      const reason = expectDeny(run(bash("git push origin main", pavilio), extra));
      expect(reason).toContain("core.hooksPath");
      expectAllow(run(bash("git push origin main", archive), extra));
    }
    // A command-local value beats the inherited one.
    expectAllow(run(bash("HUSKY=1 git push origin main", pavilio), { HUSKY: "0" }));
    // Exported, or written to git config, earlier in the same command line.
    for (const cmd of [
      "export HUSKY=0 && git push origin main",
      "export GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.hooksPath GIT_CONFIG_VALUE_0=/x; git push",
      `export GIT_CONFIG_PARAMETERS="'core.hooksPath'='/x'"\ngit push origin main`,
      "export HUSKY=0; bash -c 'git push origin main'",
      "bash -c 'export HUSKY=0; git push origin main'",
      "git config core.hooksPath /dev/null && git push origin main",
      `git -C ${pavilio} config --local Core.HooksPath .none; git push`,
      "git config set core.hooksPath /dev/null && git push",
    ]) {
      const reason = expectDeny(run(bash(cmd, pavilio)));
      expect(reason).toContain("core.hooksPath");
    }
    // Controls: other repos, harmless values, read-only config calls.
    expectAllow(run(bash("export HUSKY=0 && git push origin main", archive)));
    expectAllow(run(bash("git config core.hooksPath /dev/null && git push origin main", archive)));
    expectAllow(run(bash("export HUSKY=1 && git push origin main", pavilio)));
    expectAllow(run(bash("git config --get core.hooksPath; git push origin main", pavilio)));
    expectAllow(run(bash("git config core.autocrlf false && git push origin main", pavilio)));
  });

  it("honours an inherited GH_REPO", () => {
    const cmd = `gh pr create --title x --body "${TERM}"`;
    expectDeny(run(bash(cmd, sandbox), { GH_REPO: "gmotyl/pavilio" }));
    expectDeny(run(bash(cmd, archive), { GH_REPO: "github.com/gmotyl/pavilio" }));
    // Inherited GH_REPO beats the cwd origin…
    expectAllow(run(bash(cmd, pavilio), { GH_REPO: "gmotyl/pavilio-archive" }));
    // …and loses to -R and a command-local GH_REPO.
    expectAllow(run(bash(`${cmd} -R example/other`, sandbox), { GH_REPO: "gmotyl/pavilio" }));
    expectAllow(run(bash(`GH_REPO=example/other ${cmd}`, sandbox), { GH_REPO: "gmotyl/pavilio" }));
  });

  it("denies hooksPath overrides and HUSKY=0 on pavilio pushes", () => {
    for (const cmd of [
      "git -c core.hooksPath=/dev/null push origin main",
      "git -c Core.HooksPath= push",
      "git -c core.hookspath push origin main",
      "git --config-env=core.hooksPath=HP push origin main",
      "git --config-env core.hooksPath=HP push origin main",
      "HUSKY=0 git push origin main",
      "env HUSKY=0 git push",
      `GIT_CONFIG_PARAMETERS="'core.hooksPath'='/x'" git push origin main`,
      "GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.hooksPath GIT_CONFIG_VALUE_0=/x git push",
    ]) {
      const reason = expectDeny(run(bash(cmd, pavilio)));
      expect(reason).toContain("core.hooksPath");
    }
    expectAllow(run(bash("git -c core.hooksPath=/dev/null push origin main", archive)));
    expectAllow(run(bash("HUSKY=0 git push origin main", archive)));
    expectAllow(run(bash("git -c user.name=x push origin main", pavilio)));
    expectAllow(run(bash("HUSKY=1 git push origin main", pavilio)));
  });

  it("checks configured push refspecs and mirror refs", () => {
    // Current branch is clean; another local branch holds the term.
    git(pavilio, ["branch", `feat/${TERM}-x`]);
    expectAllow(run(bash("git push", pavilio)));
    git(pavilio, ["config", "remote.origin.push", "refs/heads/*:refs/heads/*"]);
    expectDeny(run(bash("git push", pavilio)));
    expectDeny(run(bash("git push origin", pavilio)));
    // A configured destination can hold the term on its own.
    git(pavilio, ["branch", "-D", `feat/${TERM}-x`]);
    git(pavilio, ["config", "--replace-all", "remote.origin.push", `refs/heads/main:refs/heads/${TERM}`]);
    expectDeny(run(bash("git push", pavilio)));
    // Configured tag refspecs pull in tag names.
    git(pavilio, ["config", "--replace-all", "remote.origin.push", "refs/tags/*:refs/tags/*"]);
    expectAllow(run(bash("git push", pavilio)));
    git(pavilio, ["tag", `v1-${TERM}`]);
    expectDeny(run(bash("git push", pavilio)));
    git(pavilio, ["tag", "-d", `v1-${TERM}`]);
    git(pavilio, ["config", "--unset-all", "remote.origin.push"]);
    // --mirror pushes every ref, not only branches.
    expectAllow(run(bash("git push --mirror", pavilio)));
    git(pavilio, ["update-ref", `refs/custom/${TERM}-x`, "HEAD"]);
    expectDeny(run(bash("git push --mirror", pavilio)));
    expectDeny(run(bash("git push --mirror origin", pavilio)));
  });

  it("checks refs of a remote configured as mirror", () => {
    // remote.<name>.mirror=true makes a plain `git push` push every ref.
    git(pavilio, ["config", "remote.origin.mirror", "true"]);
    expectAllow(run(bash("git push", pavilio)));
    git(pavilio, ["update-ref", `refs/custom/${TERM}-x`, "HEAD"]);
    expectDeny(run(bash("git push", pavilio)));
    expectDeny(run(bash("git push origin", pavilio)));
    // Without the setting only the current (clean) branch goes.
    git(pavilio, ["config", "--unset", "remote.origin.mirror"]);
    expectAllow(run(bash("git push", pavilio)));
  });

  it("fails open on a bad payload", () => {
    const bad = run("{not json");
    expectAllow(bad);
    expect(bad.stderr.trim().split("\n")).toHaveLength(1);

    // An unreadable list: allow, one stderr line, the term never shown.
    const missing = run(bash(`gh pr create --body "${TERM}"`, pavilio), {
      PAVILIO_BLOCKED_TERMS_FILE: join(sandbox, "no-such-list"),
    });
    expectAllow(missing);
    expect(missing.stderr.trim().split("\n")).toHaveLength(1);
    expect(missing.stderr.toLowerCase()).not.toContain(TERM);

    // Not a Bash call: allowed without a word, even when it carries a command
    // the Bash path would deny — the tool_name gate is what lets it through.
    const read = run({
      tool_name: "Read",
      tool_input: { file_path: "/x", command: `gh pr create --body "${TERM}"` },
      cwd: pavilio,
    });
    expectAllow(read);
    expect(read.stderr).toBe("");
  });

  describe("round-2 parser bypasses", () => {
    /** Single-quote `s` for a shell. */
    const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
    const nest = (cmd: string, levels: number) => {
      let out = cmd;
      for (let i = 0; i < levels; i++) out = `bash -c ${q(out)}`;
      return out;
    };

    it("keeps ordinary commands allowed", () => {
      writeFileSync(join(pavilio, "notes.md"), "Nothing to see.\n");
      // Also with the normal husky hooksPath in place.
      for (const hooks of [false, true]) {
        if (hooks) {
          mkdirSync(join(pavilio, "panel", ".husky", "_"), { recursive: true });
          writeFileSync(join(pavilio, "panel", ".husky", "_", "pre-push"), "#!/bin/sh\n");
          chmodSync(join(pavilio, "panel", ".husky", "_", "pre-push"), 0o755);
          git(pavilio, ["config", "core.hooksPath", "panel/.husky/_"]);
        }
        for (const cmd of [
          "git push",
          "git push origin main",
          "gh pr view 1",
          "gh pr create --body-file notes.md",
          "echo ok | gh pr comment --body-file -",
          `env -S "git push origin main"`,
          "/usr/bin/env HUSKY=1 git push origin main",
        ]) {
          expectAllow(run(bash(cmd, pavilio)));
        }
      }
    });

    it("tracks env assignments, -S strings and wrapper basenames", () => {
      for (const cmd of [
        "/usr/bin/env HUSKY=0 git push origin main",
        "env -u X HUSKY=0 git push",
        "env -i PATH=/usr/bin HUSKY=0 git push origin main",
        `env -S "HUSKY=0 git push origin main"`,
        `/usr/bin/env --split-string='HUSKY=0 git push'`,
      ]) {
        const reason = expectDeny(run(bash(cmd, pavilio)));
        expect(reason).toContain("core.hooksPath");
      }
      for (const cmd of ["/usr/bin/sudo git push --no-verify origin main", `env -S 'git push --no-verify origin main'`]) {
        expect(expectDeny(run(bash(cmd, pavilio)))).toContain("without --no-verify");
      }
      expectAllow(run(bash("/usr/bin/env HUSKY=0 git push origin main", archive)));
    });

    it("follows env -C and sudo -D into the target", () => {
      for (const cmd of [
        `env -C ${pavilio} git push --no-verify origin main`,
        `env --chdir=${pavilio} git push --no-verify`,
        `sudo -D ${pavilio} git push --no-verify origin main`,
        `sudo --chdir=${pavilio} git push --no-verify`,
      ]) {
        expectDeny(run(bash(cmd, sandbox)));
      }
      expectDeny(run(bash(`env -C ${pavilio} gh pr create --title x --body "${TERM}"`, sandbox)));
      // The other way round: out of the pavilio clone into another repo.
      expectAllow(run(bash(`env -C ${archive} git push --no-verify origin main`, pavilio)));
      expectAllow(run(bash(`sudo -D ${archive} gh pr create --title x --body "${TERM}"`, pavilio)));
    });

    it("drops GH_REPO removed by env -u, env -i or unset", () => {
      const body = `gh pr create --title x --body "${TERM}"`;
      for (const cmd of [`env -u GH_REPO ${body}`, `env --unset=GH_REPO ${body}`, `env -i PATH=/usr/bin ${body}`, `unset GH_REPO; ${body}`]) {
        expectDeny(run(bash(cmd, pavilio), { GH_REPO: "example/other" }));
      }
      // Removing an inherited pavilio GH_REPO falls back to the cwd repo.
      expectAllow(run(bash(`env -u GH_REPO ${body}`, archive), { GH_REPO: "gmotyl/pavilio" }));
      expectDeny(run(bash(body, archive), { GH_REPO: "gmotyl/pavilio" }));
    });

    it("fails closed on stdin from process substitution", () => {
      writeFileSync(join(pavilio, "clean.md"), "Nothing to see.\n");
      for (const cmd of [
        "gh pr create --title x --body-file - < <(git log -1 --format=%B)",
        "gh pr create --title x --body-file /dev/stdin 0< <(cat clean.md)",
        "cat < <(git log -1 --format=%B) | gh pr create --title x --body-file -",
        "gh pr create --title x --body-file - <&3",
      ]) {
        expect(expectDeny(run(bash(cmd, pavilio)))).toContain("--body-file <path>");
      }
      expectAllow(run(bash("gh pr create --title x --body-file - < <(git log -1 --format=%B)", archive)));
    });

    it("expands glob operands against the effective cwd", () => {
      mkdirSync(join(pavilio, "docs"));
      writeFileSync(join(pavilio, "docs", "a.md"), "Nothing to see.\n");
      writeFileSync(join(pavilio, "docs", "b.md"), `Mentions ${TERM}.\n`);
      for (const cmd of [
        "cat docs/*.md | gh pr create --title x --body-file -",
        "cat docs/{a,b}.md | gh pr create --title x --body-file -",
        "cat docs/[ab].md | gh pr create --title x --body-file -",
        "gh pr create --title x --body-file docs/b?md",
        `gh pr create --title x --body "$(cat docs/*.md)"`,
        `cd docs && cat *.md | gh pr create --title x --body-file -`,
      ]) {
        expect(expectDeny(run(bash(cmd, pavilio)))).not.toContain("--body-file <path>");
      }
      expectAllow(run(bash("cat docs/a*.md | gh pr create --title x --body-file -", pavilio)));
      expectAllow(run(bash("cat docs/*.txt | gh pr create --title x --body-file -", pavilio)));
      expectAllow(run(bash("cat docs/*.md | gh pr create --title x --body-file -", archive)));
    });

    it("scans the values of referenced variables", () => {
      const inherited = { BODY: `about ${TERM}` };
      for (const cmd of [
        `gh pr create --title x --body "$BODY"`,
        "gh pr create --title x --body ${BODY}",
        "gh issue comment 1 --body=$BODY",
      ]) {
        expectDeny(run(bash(cmd, pavilio), inherited));
      }
      // Exported or assigned earlier in the command line, from another variable.
      expectDeny(run(bash(`export NOTE="$BODY"; gh pr create --title x --body "$NOTE"`, pavilio), inherited));
      expectDeny(run(bash(`gh pr create --title x --body "$BODY"`, sandbox), { ...inherited, GH_REPO: "gmotyl/pavilio" }));
      // Unset or unreferenced variables add nothing.
      expectAllow(run(bash(`gh pr create --title x --body "$UNSET_X"`, pavilio), { OTHER: TERM }));
      expectAllow(run(bash(`gh pr create --title x --body "$BODY"`, archive), inherited));
    });

    it("reads body files named through a variable", () => {
      writeFileSync(join(pavilio, "notes.md"), `Mentions ${TERM}.\n`);
      writeFileSync(join(pavilio, "clean.md"), "Nothing to see.\n");
      const inherited = { FILE: "notes.md" };
      for (const cmd of [
        `gh pr create --title x --body-file "$FILE"`,
        "gh issue create --title x -F $FILE",
        "gh pr create --title x --body-file=${FILE}",
        "gh api repos/gmotyl/pavilio/issues -F body=@$FILE",
        `cat "$FILE" | gh pr create --title x --body-file -`,
        `gh pr create --title x --body "$(cat "$FILE")"`,
        `gh pr create --title x --body-file - < "$FILE"`,
      ]) {
        expectDeny(run(bash(cmd, pavilio), inherited));
      }
      // Assigned or exported earlier in the command line; the later value wins.
      for (const cmd of [
        `FILE=notes.md; gh pr create --title x --body-file "$FILE"`,
        `export FILE=notes.md && gh pr create --title x --body-file "$FILE"`,
        `FILE=clean.md; export FILE=notes.md; gh pr create --title x --body-file "$FILE"`,
        `export FILE=clean.md; FILE=notes.md; cat "$FILE" | gh pr create --title x --body-file -`,
      ]) {
        expectDeny(run(bash(cmd, pavilio), { FILE: "clean.md" }));
      }
      // A command-local assignment does not change the expansion of its own words.
      expectDeny(run(bash(`FILE=clean.md gh pr create --title x --body-file "$FILE"`, pavilio), inherited));
      // An expansion the hook cannot resolve fails closed.
      expectDeny(run(bash("gh pr create --title x --body-file ${FILE:-notes.md}", pavilio)));
      // Controls: a clean file, an unset variable (empty operand), another repo.
      expectAllow(run(bash(`gh pr create --title x --body-file "$FILE"`, pavilio), { FILE: "clean.md" }));
      expectAllow(run(bash(`gh pr create --title x --body-file "$FILE"`, pavilio)));
      expectAllow(run(bash(`gh pr create --title x --body-file "$FILE"`, archive), inherited));
    });

    it("denies an empty core.hooksPath", () => {
      // Present but empty is set (git config --get exits 0), unlike a missing key.
      git(pavilio, ["config", "core.hooksPath", ""]);
      expect(expectDeny(run(bash("git push origin main", pavilio)))).toContain("pre-push");
      expectAllow(run(bash("git push origin main", archive)));
      git(pavilio, ["config", "--unset", "core.hooksPath"]);
      expectAllow(run(bash("git push origin main", pavilio)));
    });

    it("denies a persisted core.hooksPath without a pre-push hook", () => {
      for (const value of ["/dev/null", ".none", "panel/.husky/_"]) {
        git(pavilio, ["config", "core.hooksPath", value]);
        expect(expectDeny(run(bash("git push origin main", pavilio)))).toContain("pre-push");
        expectAllow(run(bash("git push origin main", archive)));
      }
      // A hook that exists but cannot run guards nothing either.
      const hooks = join(pavilio, "panel", ".husky", "_");
      mkdirSync(hooks, { recursive: true });
      writeFileSync(join(hooks, "pre-push"), "#!/bin/sh\n");
      chmodSync(join(hooks, "pre-push"), 0o644);
      expectDeny(run(bash("git push origin main", pavilio)));
      chmodSync(join(hooks, "pre-push"), 0o755);
      expectAllow(run(bash("git push origin main", pavilio)));
      // Relative to the top of the working tree, wherever the push runs.
      expectAllow(run(bash("cd panel && git push origin main", pavilio)));
      // An absolute directory with an executable pre-push passes too.
      git(pavilio, ["config", "core.hooksPath", hooks]);
      expectAllow(run(bash("git push origin main", pavilio)));
    });

    it("applies -c config to mirror, pushurl and push.default", () => {
      git(pavilio, ["update-ref", `refs/custom/${TERM}-x`, "HEAD"]);
      expectDeny(run(bash("git -c remote.origin.mirror=true push origin", pavilio)));
      expectDeny(run(bash("git -c remote.origin.mirror push", pavilio)));
      git(pavilio, ["update-ref", "-d", `refs/custom/${TERM}-x`]);
      expectAllow(run(bash("git -c remote.origin.mirror=true push origin", pavilio)));
      // A push URL set on the command line makes another clone's push a pavilio one.
      const reason = expectDeny(
        run(bash("git -c remote.origin.pushurl=https://github.com/gmotyl/pavilio push --no-verify origin main", archive)),
      );
      expect(reason).toContain("without --no-verify");
    });

    it("checks every branch under push.default=matching and the upstream name", () => {
      git(pavilio, ["branch", `feat/${TERM}-x`]);
      expectAllow(run(bash("git push", pavilio)));
      expectDeny(run(bash("git -c push.default=matching push", pavilio)));
      expectDeny(run(bash("git -c push.default=matching push origin", pavilio)));
      git(pavilio, ["config", "push.default", "matching"]);
      expectDeny(run(bash("git push", pavilio)));
      expectAllow(run(bash("git push", archive)));
      git(pavilio, ["config", "--unset", "push.default"]);
      git(pavilio, ["branch", "-D", `feat/${TERM}-x`]);
      // upstream pushes to the merge ref, whose name can differ.
      git(pavilio, ["config", "branch.main.remote", "origin"]);
      git(pavilio, ["config", "branch.main.merge", `refs/heads/${TERM}`]);
      expectDeny(run(bash("git -c push.default=upstream push", pavilio)));
    });

    it("enumerates every ref for configured wildcard push refspecs", () => {
      git(pavilio, ["config", "remote.origin.push", "refs/custom/*:refs/heads/topic-*"]);
      git(pavilio, ["update-ref", "refs/custom/clean", "HEAD"]);
      expectAllow(run(bash("git push", pavilio)));
      git(pavilio, ["update-ref", `refs/custom/${TERM}-x`, "HEAD"]);
      expectDeny(run(bash("git push", pavilio)));
      expectDeny(run(bash("git push origin", pavilio)));
    });

    it("denies gh or git push nested past the shell depth limit", () => {
      // Within the limit the nested command is checked as usual.
      expectAllow(run(bash(nest("git push origin main", 4), pavilio)));
      expect(expectDeny(run(bash(nest("git push --no-verify origin main", 4), pavilio)))).toContain("without --no-verify");
      // Past it the target is unknown: fail closed for gh and git push only.
      for (const inner of ["git push origin main", "gh pr view 1"]) {
        expect(expectDeny(run(bash(nest(inner, 5), sandbox)))).toContain("nested");
      }
      expectAllow(run(bash(nest("git status", 5), pavilio)));
      expectAllow(run(bash(nest("ls", 5), pavilio)));
    });
  });
});
