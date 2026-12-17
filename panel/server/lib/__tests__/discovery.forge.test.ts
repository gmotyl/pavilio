import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";

vi.mock("../../config", () => ({ getConfig: () => ({ projectsDir: tmpdir() }) }));

import { readRepos } from "../discovery";

describe("readRepos forge override", () => {
  let dir = "";

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "discovery-forge-"));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  const write = (entries: unknown[]): void => writeFileSync(join(dir, "repos.json"), JSON.stringify(entries));

  it("readRepos keeps a valid forge override", () => {
    write([
      { name: "gl", path: "/nowhere/gl", forge: "gitlab" },
      { name: "gh", path: "/nowhere/gh", forge: "github" },
    ]);
    const [gl, gh] = readRepos(dir, "proj");
    expect(gl.forge).toBe("gitlab");
    expect(gh.forge).toBe("github");
  });

  it("readRepos drops an unknown forge value", () => {
    write([
      { name: "a", path: "/nowhere/a" },
      { name: "b", path: "/nowhere/b", forge: "bitbucket" },
      { name: "c", path: "/nowhere/c", forge: 1 },
    ]);
    const repos = readRepos(dir, "proj");
    expect(repos).toHaveLength(3);
    for (const r of repos) expect(r).not.toHaveProperty("forge");
  });
});

describe("readRepos githubUser", () => {
  let dir = "";
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "discovery-ghuser-"));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  const write = (entries: unknown[]): void => writeFileSync(join(dir, "repos.json"), JSON.stringify(entries));

  it("normalizes mixed case", () => {
    write([
      { name: "a", path: "/nowhere/a", githubUser: "Fake-User1" },
      { name: "b", path: "/nowhere/b" },
    ]);
    const [a, b] = readRepos(dir, "proj");
    expect(a.githubUser).toBe("fake-user1");
    expect(b).not.toHaveProperty("githubUser");
  });

  it("accepts 1- and 39-character logins", () => {
    write([
      { name: "a", path: "/nowhere/a", githubUser: "x" },
      { name: "b", path: "/nowhere/b", githubUser: "a".repeat(39) },
    ]);
    const [a, b] = readRepos(dir, "proj");
    expect(a.githubUser).toBe("x");
    expect(b.githubUser).toBe("a".repeat(39));
  });

  it("rejects paths, malformed and non-string values", () => {
    const bad = ["../fake", "/home/fake", "fake/user", "-fake", "fake-", "fa--ke", "", "a".repeat(40), "fäke", 7, null, {}];
    write(bad.map((githubUser, i) => ({ name: `r${i}`, path: `/nowhere/r${i}`, githubUser })));
    const repos = readRepos(dir, "proj");
    expect(repos).toHaveLength(bad.length);
    for (const r of repos) expect(r.githubUser).toEqual({ invalid: true });
  });
});
