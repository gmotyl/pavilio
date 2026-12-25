import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import request from "supertest";
import { execSync } from "child_process";
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { configMock, makeApp } from "../../test-kit";

let repoDir = "";

vi.mock("../../config", () => configMock(() => repoDir));
vi.mock("../../watcher", () => ({ broadcast: vi.fn() }));
vi.mock("../../lib/syncRepo", () => ({ syncRepo: vi.fn() }));
vi.mock("../../lib/hostname", () => ({ machineHostname: () => "test-host" }));

import gitRouter from "../git";

function sh(cmd: string) {
  execSync(cmd, { cwd: repoDir, stdio: "pipe" });
}

describe("GET /api/git/status", () => {
  beforeEach(() => {
    repoDir = mkdtempSync(join(tmpdir(), "gitstatus-"));
    sh("git init -q");
    sh("git -c user.email=t@t -c user.name=t commit -q --allow-empty -m init");
  });
  afterEach(() => rmSync(repoDir, { recursive: true, force: true }));

  it("lists each file inside an untracked directory individually (-uall)", async () => {
    mkdirSync(join(repoDir, "newdir"));
    writeFileSync(join(repoDir, "newdir", "a.txt"), "a");
    writeFileSync(join(repoDir, "newdir", "b.txt"), "b");

    const res = await request(makeApp(gitRouter, "/api/git")).get(
      `/api/git/status?repo=${encodeURIComponent(repoDir)}`,
    );
    expect(res.status).toBe(200);
    const paths = res.body.map((f: { path: string }) => f.path);
    expect(paths).toContain("newdir/a.txt");
    expect(paths).toContain("newdir/b.txt");
    // no collapsed "dir/" entries
    expect(paths.some((p: string) => p.endsWith("/"))).toBe(false);
  });
});
