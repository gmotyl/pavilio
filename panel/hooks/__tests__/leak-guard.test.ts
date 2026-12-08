import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
});
