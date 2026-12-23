import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

/**
 * panel/.husky/pre-push — the leak guard and local gate a push runs through.
 *
 * Each case drives a real `git push` from a sandbox clone into a local bare
 * remote, with the real hook installed the way husky runs it (`sh -e`) and the
 * real blocked-terms script beside it. `pnpm` and `gitleaks` are PATH shims that
 * record their calls; the consumer guard is a stub that records its argv. The
 * blocked-terms list is a temp file with a neutral term (`acme`).
 */

const ROOT = resolve(__dirname, "../../..");
const HOOK = join(ROOT, "panel", ".husky", "pre-push");
const BLOCKED_TERMS = join(ROOT, "scripts", "git-hooks", "blocked-terms");

let sandbox: string;
let repo: string;
let remote: string;
let bin: string;
let calls: string;

function env(opts: { gitleaks?: boolean; extra?: Record<string, string> } = {}): NodeJS.ProcessEnv {
  const base = { ...process.env };
  delete base.PAVILIO_BLOCKED_TERMS;
  // Set when this suite itself runs outside the queue (from this very hook, for
  // one); inherited, it would answer for the hook.
  delete base.PAVILIO_TEST_QUEUE;
  // Git exports these into hooks in linked worktrees; inherited, they would
  // point every fixture git call at the real repository.
  delete base.GIT_DIR;
  delete base.GIT_WORK_TREE;
  delete base.GIT_INDEX_FILE;
  // Only the shims and the system dirs: a real gitleaks (or pnpm) elsewhere on
  // the developer's PATH must not answer for the shims.
  const path = opts.gitleaks === false ? join(sandbox, "bin-nogitleaks") : bin;
  return {
    ...base,
    PATH: `${path}:/usr/bin:/bin`,
    XDG_CONFIG_HOME: join(sandbox, "config"),
    HOME: join(sandbox, "home"),
    GIT_CONFIG_GLOBAL: join(sandbox, "gitconfig"),
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "t",
    GIT_AUTHOR_EMAIL: "t@example.com",
    GIT_COMMITTER_NAME: "t",
    GIT_COMMITTER_EMAIL: "t@example.com",
    PAVILIO_BLOCKED_TERMS_FILE: join(sandbox, "terms"),
    CALLS: calls,
    ...opts.extra,
  };
}

function git(args: string[], cwd = repo) {
  const r = spawnSync("git", args, { cwd, env: env(), encoding: "utf8" });
  expect(r.status, `git ${args.join(" ")}: ${r.stderr}`).toBe(0);
  return r.stdout.trim();
}

function commit(path: string, content: string, message = `edit ${path}`) {
  mkdirSync(join(repo, path, ".."), { recursive: true });
  writeFileSync(join(repo, path), content);
  git(["add", "--", path]);
  git(["commit", "-q", "-m", message]);
  return git(["rev-parse", "HEAD"]);
}

/** A push with the hook enabled. */
function push(args: string[], opts: Parameters<typeof env>[0] = {}) {
  const r = spawnSync("git", ["push", ...args], { cwd: repo, env: env(opts), encoding: "utf8" });
  return { status: r.status, output: `${r.stdout}${r.stderr}` };
}

/** The recorded calls, one per line: `<tool> <args…>`. */
function recorded(): string[] {
  return existsSync(calls) ? readFileSync(calls, "utf8").split("\n").filter(Boolean) : [];
}

function shim(dir: string, name: string, body: string) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, name), `#!/bin/sh\n${body}\n`);
  chmodSync(join(dir, name), 0o755);
}

beforeEach(() => {
  sandbox = mkdtempSync(join(tmpdir(), "pre-push-hook-"));
  repo = join(sandbox, "repo");
  remote = join(sandbox, "remote.git");
  bin = join(sandbox, "bin");
  calls = join(sandbox, "calls");
  mkdirSync(join(sandbox, "home"));
  writeFileSync(join(sandbox, "terms"), "acme\n");

  const record = 'printf \'%s\\n\' "$(basename "$0") $*" >> "$CALLS"';
  shim(bin, "pnpm", record);
  shim(bin, "gitleaks", `${record}\nexit "\${GITLEAKS_EXIT:-0}"`);
  shim(join(sandbox, "bin-nogitleaks"), "pnpm", record);

  git(["init", "-q", "--bare", "-b", "main", remote], sandbox);
  mkdirSync(repo);
  git(["init", "-q", "-b", "main"]);
  git(["remote", "add", "origin", remote]);

  // The hook and the scripts it calls, where they sit in a pavilio clone; kept
  // out of the fixture's history so blocked-terms only judges fixture content.
  mkdirSync(join(repo, "panel", ".husky"), { recursive: true });
  mkdirSync(join(repo, "scripts", "git-hooks"), { recursive: true });
  copyFileSync(HOOK, join(repo, "panel", ".husky", "pre-push"));
  copyFileSync(BLOCKED_TERMS, join(repo, "scripts", "git-hooks", "blocked-terms"));
  shim(join(repo, "scripts", "git-hooks"), "pre-push", 'printf \'%s\\n\' "guard $*" >> "$CALLS"');
  writeFileSync(join(repo, ".git", "info", "exclude"), "panel/.husky/\nscripts/git-hooks/\n");

  commit("README.md", "hello\n");
  git(["push", "-q", "--no-verify", "origin", "main"]);
  git(["fetch", "-q", "origin"]);

  // Installed as husky does: its wrapper runs the hook with `sh -e`.
  shim(join(repo, ".git", "hooks"), "pre-push", 'exec sh -e panel/.husky/pre-push "$@"');
});

afterEach(() => {
  rmSync(sandbox, { recursive: true, force: true });
});

describe("pre-push hook", () => {
  it("deletion-only push exits 0 without running any gate", () => {
    git(["push", "-q", "--no-verify", "origin", "main:old", "main:older"]);
    // A term on the checked-out branch: blocked terms over origin/main..HEAD
    // would refuse the push if it ran.
    commit("notes.txt", "acme\n", "local only");

    const r = push(["origin", "--delete", "old", "older"]);
    expect(r.status, r.output).toBe(0);
    expect(recorded()).toEqual([]);
    expect(r.output).not.toContain("blocked-terms");
  });

  it("runs the normal gate for the update when a push mixes a deletion with one", () => {
    git(["push", "-q", "--no-verify", "origin", "main:old"]);
    git(["checkout", "-q", "-b", "topic"]);
    commit("panel/src/a.ts", "export const a = 1;\n");

    const r = push(["origin", ":old", "topic"]);
    expect(r.status, r.output).toBe(0);
    expect(recorded()).toContain("guard origin " + remote);
    expect(recorded()).toContain("pnpm lint");
  });

  it("refuses a pushed non-HEAD ref whose intermediate commit adds a term", () => {
    git(["checkout", "-q", "-b", "topic"]);
    commit("notes/a.txt", "ok\nvisit acme.example.com\n", "add notes");
    const adding = git(["rev-parse", "--short", "HEAD"]);
    commit("notes/a.txt", "ok\n", "tidy notes");
    git(["checkout", "-q", "main"]);

    const r = push(["origin", "topic"]);
    expect(r.status).not.toBe(0);
    expect(r.output).toContain(adding);
    expect(r.output.toLowerCase()).not.toContain("acme");
    expect(recorded().filter((c) => c.startsWith("pnpm"))).toEqual([]);
    expect(git(["ls-remote", "--heads", remote, "topic"])).toBe("");
  });

  it("refuses a push whose remote ref name holds a term", () => {
    // Content, paths and messages are all clean: only the ref name the push
    // creates on the remote holds the term.
    git(["checkout", "-q", "-b", "topic"]);
    commit("c.txt", "clean\n");

    const r = push(["origin", "HEAD:refs/heads/acme-topic"]);
    expect(r.status).not.toBe(0);
    expect(r.output).toContain("pre-push: refusing a ref name that failed the blocked-terms check");
    const hookLines = r.output.split("\n").filter((l) => /^(pre-push|blocked-terms):/.test(l));
    expect(hookLines.join("\n").toLowerCase()).not.toContain("acme");
    expect(recorded().filter((c) => c.startsWith("pnpm"))).toEqual([]);
    expect(git(["ls-remote", "--heads", remote, "acme-topic"])).toBe("");
  });

  it("refuses a push whose local ref name holds a term", () => {
    // Only the local branch name holds the term; the remote ref and every
    // commit are clean.
    git(["checkout", "-q", "-b", "acme-topic"]);
    commit("c.txt", "clean\n");

    const r = push(["origin", "acme-topic:refs/heads/topic"]);
    expect(r.status).not.toBe(0);
    expect(r.output).toContain("pre-push: refusing a ref name that failed the blocked-terms check");
    const hookLines = r.output.split("\n").filter((l) => /^(pre-push|blocked-terms):/.test(l));
    expect(hookLines.join("\n").toLowerCase()).not.toContain("acme");
    expect(recorded().filter((c) => c.startsWith("pnpm"))).toEqual([]);
    expect(git(["ls-remote", "--heads", remote, "topic"])).toBe("");
  });

  it("says the list is unreadable or invalid when the ref-name check cannot run", () => {
    // An invalid pattern makes blocked-terms exit 2: still a refusal, but not
    // one that blames the ref name.
    writeFileSync(join(sandbox, "terms"), "(\n");
    git(["checkout", "-q", "-b", "topic"]);
    commit("c.txt", "clean\n");

    const r = push(["origin", "topic"]);
    expect(r.status).not.toBe(0);
    expect(r.output).toContain("pre-push: the blocked-terms list is unreadable or invalid");
    expect(r.output).not.toContain("refusing a ref name that failed");
    expect(recorded().filter((c) => c.startsWith("pnpm"))).toEqual([]);
    expect(git(["ls-remote", "--heads", remote, "topic"])).toBe("");
  });

  it("lets a push delete a ref whose name holds a term", () => {
    git(["push", "-q", "--no-verify", "origin", "main:acme-old"]);

    const r = push(["origin", "--delete", "acme-old"]);
    expect(r.status, r.output).toBe(0);
    expect(git(["ls-remote", "--heads", remote, "acme-old"])).toBe("");
  });

  it("refuses an annotated tag whose message holds a term", () => {
    // The tagged commit is main's published tip, so its tree, paths, range and
    // commit messages are all clean: only the tag object's message holds the term.
    git(["tag", "-a", "v3", "-m", "acme release"]);

    const r = push(["origin", "v3"]);
    expect(r.status).not.toBe(0);
    expect(r.output.toLowerCase()).not.toContain("acme");
    expect(recorded().filter((c) => c.startsWith("pnpm"))).toEqual([]);
    expect(git(["ls-remote", "--tags", remote, "v3"])).toBe("");
  });

  it("scans the tree of each pushed ref, not HEAD", () => {
    // The term is already on the remote topic branch (it predates the list), so
    // the pushed range — remote sha..new tip — never adds it. Only a scan of the
    // pushed ref's tree finds it; HEAD (main) is clean.
    git(["checkout", "-q", "-b", "topic"]);
    commit("notes.txt", "acme\n", "old notes");
    git(["push", "-q", "--no-verify", "origin", "topic"]);
    commit("c.txt", "clean\n");
    git(["checkout", "-q", "main"]);

    const r = push(["origin", "topic"]);
    expect(r.status).not.toBe(0);
    expect(r.output).toContain("blocked-terms: blocked term in tracked content");
    expect(r.output.toLowerCase()).not.toContain("acme");
    expect(recorded().filter((c) => c.startsWith("pnpm"))).toEqual([]);
  });

  it("scans an existing remote branch from its remote sha", () => {
    git(["checkout", "-q", "-b", "topic"]);
    const first = commit("a.txt", "one\n");
    git(["push", "-q", "--no-verify", "origin", "topic"]);
    const second = commit("a.txt", "two\n");

    const r = push(["origin", "topic"]);
    expect(r.status, r.output).toBe(0);
    expect(recorded()).toContain(`gitleaks git --no-banner --redact --log-opts=${first}..${second}`);
  });

  it("uses origin/main as the base for a new branch", () => {
    // A term already published on main: a whole-history scan would refuse.
    commit("b.txt", "clean\n", "acme note");
    git(["push", "-q", "--no-verify", "origin", "main"]);
    git(["fetch", "-q", "origin"]);
    git(["checkout", "-q", "-b", "topic"]);
    const tip = commit("c.txt", "clean\n");

    const r = push(["origin", "topic"]);
    expect(r.status, r.output).toBe(0);
    expect(recorded()).toContain(`gitleaks git --no-banner --redact --log-opts=origin/main..${tip}`);
  });

  it("refuses the push when gitleaks reports a finding", () => {
    git(["checkout", "-q", "-b", "topic"]);
    commit("c.txt", "clean\n");

    const r = push(["origin", "topic"], { extra: { GITLEAKS_EXIT: "1" } });
    expect(r.status).not.toBe(0);
    expect(recorded().filter((c) => c.startsWith("pnpm"))).toEqual([]);
  });

  it("warns and continues when gitleaks is missing", () => {
    const probe = spawnSync("sh", ["-c", "command -v gitleaks"], { env: env({ gitleaks: false }) });
    expect(probe.status, "a gitleaks outside the shims is on the test PATH").not.toBe(0);
    git(["checkout", "-q", "-b", "topic"]);
    commit("c.txt", "clean\n");

    const r = push(["origin", "topic"], { gitleaks: false });
    expect(r.status, r.output).toBe(0);
    expect(r.output).toContain("pre-push: gitleaks not installed, secrets scan skipped");
    expect(recorded()).toEqual(["guard origin " + remote, "pnpm lint", "pnpm knip"]);
  });

  it("never runs the fast run", () => {
    git(["checkout", "-q", "-b", "topic"]);
    const tip = commit("panel/src/a.ts", "export const a = 1;\n");
    let r = push(["origin", "topic"]);
    expect(r.status, r.output).toBe(0);
    expect(recorded()).toEqual([
      "guard origin " + remote,
      `gitleaks git --no-banner --redact --log-opts=origin/main..${tip}`,
      "pnpm lint",
      "pnpm knip",
    ]);

    // A slow subject adds the slow project, still without the fast run.
    rmSync(calls);
    commit("scripts/tool.sh", "echo hi\n");
    r = push(["origin", "topic"]);
    expect(r.status, r.output).toBe(0);
    const pnpm = recorded().filter((c) => c.startsWith("pnpm"));
    expect(pnpm).toEqual(["pnpm lint", "pnpm knip", "pnpm test:slow"]);
  });

  it("runs the slow project outside the test queue", () => {
    // Git holds the connection to the remote open while the hook runs, so the
    // slow project must not wait there for somebody else's tests.
    shim(bin, "pnpm", 'printf \'%s\\n\' "pnpm $* queue=${PAVILIO_TEST_QUEUE-unset}" >> "$CALLS"\n[ "$*" != "test:slow" ] || exit "${SLOW_EXIT:-0}"');
    git(["checkout", "-q", "-b", "topic"]);
    commit("scripts/tool.sh", "echo hi\n");

    const refused = push(["origin", "topic"], { extra: { SLOW_EXIT: "1" } });
    expect(refused.status).not.toBe(0);
    expect(recorded()).toContain("pnpm test:slow queue=off");
    expect(git(["ls-remote", "--heads", remote, "topic"])).toBe("");

    const r = push(["origin", "topic"]);
    expect(r.status, r.output).toBe(0);
    expect(git(["ls-remote", "--heads", remote, "topic"])).not.toBe("");
  });
});
