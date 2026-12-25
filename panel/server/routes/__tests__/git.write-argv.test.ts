import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import request from "supertest";
import { execSync } from "child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { configMock, makeApp } from "../../test-kit";
import { gitSafeEnv } from "../../lib/gitEnv";

let tmp = "";
let repoDir = "";

vi.mock("../../config", () => configMock(() => join(tmp, "projects")));
vi.mock("../../watcher", () => ({ broadcast: vi.fn() }));

import gitRouter from "../git";

const app = () => makeApp(gitRouter, "/api/git");

function sh(cmd: string): string {
  return execSync(`git ${cmd}`, { cwd: repoDir, stdio: "pipe", env: gitSafeEnv(), encoding: "utf-8" });
}

beforeEach(() => {
  // Diagnostics asserted below are git's English ones.
  vi.stubEnv("LC_ALL", "C");
  tmp = mkdtempSync(join(tmpdir(), "git-write-"));
  repoDir = join(tmp, "repo");
  execSync(`git init -q "${repoDir}"`, { stdio: "pipe", env: gitSafeEnv() });
  sh("config user.email t@t");
  sh("config user.name t");
  // Beats a global core.hooksPath, which would run hooks from elsewhere instead.
  sh(`config core.hooksPath "${join(repoDir, ".git", "hooks")}"`);
  sh("symbolic-ref HEAD refs/heads/main");
  writeFileSync(join(repoDir, "a.txt"), "a\n");
  sh("add a.txt");
  sh("commit -q -m base");
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(tmp, { recursive: true, force: true });
});

/** A bare `origin` that a plain push from the repo reaches, whatever the user's push.default. */
function addOrigin(): string {
  const origin = join(tmp, "origin.git");
  execSync(`git init -q --bare "${origin}"`, { stdio: "pipe", env: gitSafeEnv() });
  // A push runs origin's receive hooks too.
  execSync(`git config core.hooksPath "${join(origin, "hooks")}"`, { cwd: origin, stdio: "pipe", env: gitSafeEnv() });
  sh(`remote add origin "${origin}"`);
  sh("config push.default current");
  return origin;
}

// Each payload would create `pwned` in the repo if it ever reached a shell.
const pwned = () => join(repoDir, "pwned");

describe("git writes never reach a shell", () => {
  it("stages a filename carrying shell syntax literally", async () => {
    const name = "a$(touch pwned)`touch pwned`.txt";
    writeFileSync(join(repoDir, name), "x\n");
    const res = await request(app()).post("/api/git/stage").send({ files: [name], repo: repoDir });
    expect(res.status).toBe(200);
    expect(existsSync(pwned())).toBe(false);
    expect(sh("diff --cached --name-only -z").split("\0")).toContain(name);
  });

  it("stages a filename that looks like an option as a path", async () => {
    writeFileSync(join(repoDir, "-A"), "x\n");
    writeFileSync(join(repoDir, "other.txt"), "x\n");
    const res = await request(app()).post("/api/git/stage").send({ files: ["-A"], repo: repoDir });
    expect(res.status).toBe(200);
    expect(sh("diff --cached --name-only").trim()).toBe("-A");
  });

  it("stages only the named file when its name carries glob characters", async () => {
    writeFileSync(join(repoDir, "b[1].ts"), "x\n");
    writeFileSync(join(repoDir, "b1.ts"), "x\n");
    const res = await request(app()).post("/api/git/stage").send({ files: ["b[1].ts"], repo: repoDir });
    expect(res.status).toBe(200);
    expect(sh("diff --cached --name-only").trim()).toBe("b[1].ts");
  });

  it("commits a message with backticks and $() verbatim", async () => {
    writeFileSync(join(repoDir, "a.txt"), "b\n");
    sh("add a.txt");
    const message = 'msg `touch pwned` $(touch pwned) "quoted" \\ end';
    const res = await request(app()).post("/api/git/commit").send({ message, repo: repoDir });
    expect(res.status).toBe(200);
    expect(existsSync(pwned())).toBe(false);
    expect(sh("log -1 --format=%B").trim()).toBe(message);
  });

  it("refuses a branch that looks like an option and never runs shell syntax in one", async () => {
    let res = await request(app()).post("/api/git/checkout").send({ branch: "--orphan=x", repo: repoDir });
    expect(res.status).toBe(400);
    res = await request(app()).post("/api/git/checkout").send({ branch: "x$(touch pwned)", repo: repoDir });
    expect(res.status).toBe(409);
    expect(existsSync(pwned())).toBe(false);
  });

  it("greps for a query carrying shell syntax literally", async () => {
    const q = "$(touch pwned)";
    writeFileSync(join(repoDir, "a.txt"), `has ${q} inside\n`);
    sh("add a.txt");
    const res = await request(app()).get(`/api/git/grep?q=${encodeURIComponent(q)}&repo=${encodeURIComponent(repoDir)}`);
    expect(res.status).toBe(200);
    expect(existsSync(pwned())).toBe(false);
    expect(res.body).toEqual([{ relativePath: "a.txt", project: "", matches: [{ line: 1, text: `has ${q} inside` }] }]);
    const scoped = await request(app()).get(
      `/api/git/grep?q=inside&files=${encodeURIComponent("x$(touch pwned).txt,a.txt")}&repo=${encodeURIComponent(repoDir)}`,
    );
    expect(scoped.status).toBe(200);
    expect(scoped.body).toHaveLength(1);
    expect(existsSync(pwned())).toBe(false);
  });

  it("checks out an existing branch", async () => {
    sh("branch feat/x");
    const res = await request(app()).post("/api/git/checkout").send({ branch: "feat/x", repo: repoDir });
    expect(res.status).toBe(200);
    expect(res.body.branch).toBe("feat/x");
  });
});

describe("git writes run the repository's hooks", () => {
  function hook(name: string, body: string): void {
    const path = join(repoDir, ".git", "hooks", name);
    mkdirSync(join(repoDir, ".git", "hooks"), { recursive: true });
    writeFileSync(path, `#!/bin/sh\n${body}\n`);
    chmodSync(path, 0o755);
  }

  it("status answers while a push waits on its pre-push hook", async () => {
    const origin = addOrigin();
    const waiting = join(tmp, "hook-waiting");
    const release = join(tmp, "hook-release");
    // Gives up after about 2 s, so a failed test leaves no process behind. Shorter than the
    // wait below, and both fit the default test limit: a push that blocks the server then
    // fails on `pushAnswered`, not on a time limit.
    hook(
      "pre-push",
      `touch "${waiting}"
i=0
while [ ! -e "${release}" ]; do
  i=$((i + 1))
  [ "$i" -gt 20 ] && exit 1
  sleep 0.1
done`,
    );

    let pushAnswered = false;
    const push = request(app())
      .post("/api/git/push")
      .send({ repo: repoDir })
      .then((res) => {
        pushAnswered = true;
        return res;
      });
    try {
      await vi.waitFor(() => expect(existsSync(waiting)).toBe(true), { timeout: 2_500 });
      const status = await request(app()).get(`/api/git/status?repo=${encodeURIComponent(repoDir)}`);
      expect(status.status).toBe(200);
      expect(pushAnswered).toBe(false);
    } finally {
      writeFileSync(release, "");
      await push;
    }
    const pushed = await push;
    expect(pushed.status).toBe(200);
    expect(pushed.body).toEqual({ ok: true });
    expect(execSync("git rev-parse main", { cwd: origin, env: gitSafeEnv(), encoding: "utf-8" })).toBe(sh("rev-parse main"));
  });

  it("a pre-commit hook can use a glob pathspec", async () => {
    const seen = join(tmp, "seen");
    hook("pre-commit", `git diff --cached --name-only -- '*.ts' > "${seen}"`);
    mkdirSync(join(repoDir, "src"));
    writeFileSync(join(repoDir, "src", "a.ts"), "export {};\n");
    sh("add src/a.ts");
    const res = await request(app()).post("/api/git/commit").send({ message: "add a", repo: repoDir });
    expect(res.status).toBe(200);
    expect(readFileSync(seen, "utf-8").trim()).toBe("src/a.ts");
  });
});

describe("a push git refuses answers git's own error", () => {
  const push = (repo: string) => request(app()).post("/api/git/push").send({ repo });

  it("outside a git repository", async () => {
    const plain = join(tmp, "plain");
    mkdirSync(plain);
    // Keeps git from finding a repository around the temp dir, which this would really push.
    vi.stubEnv("GIT_CEILING_DIRECTORIES", tmp);
    const res = await push(plain);
    expect(res.status).toBe(500);
    expect(res.body.error).toMatch(/^Command failed: git push\nfatal: not a git repository/);
  });

  it("with a detached HEAD", async () => {
    addOrigin();
    sh("checkout -q --detach");
    const res = await push(repoDir);
    expect(res.status).toBe(500);
    expect(res.body.error).toMatch(/^Command failed: git push\nfatal: You are not currently on a branch\./);
  });

  it("on a branch without a commit", async () => {
    addOrigin();
    sh("symbolic-ref HEAD refs/heads/unborn");
    const res = await push(repoDir);
    expect(res.status).toBe(500);
    expect(res.body.error).toMatch(/^Command failed: git push\nerror: src refspec \S*unborn does not match any/);
  });
});
