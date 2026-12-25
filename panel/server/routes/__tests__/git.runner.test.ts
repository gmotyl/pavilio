import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as childProcess from "child_process";
import express from "express";
import { mkdirSync, writeFileSync } from "fs";
import { join } from "path";
import request from "supertest";
import { configMock, makeApp, withProjectsDir } from "../../test-kit";
import { callsOf, exitError, queueResult, resetRunner, timeoutError } from "./git.harness";

const projects = withProjectsDir("git-runner-");

vi.mock("../../config", () => configMock(() => projects.dir()));
vi.mock("../../watcher", () => ({ broadcast: vi.fn() }));
vi.mock("../../lib/git/run", async (original) =>
  (await import("./git.harness")).fakeRun(await original<typeof import("../../lib/git/run")>()),
);
// Every way to start a process becomes a spy; none may be called.
vi.mock("child_process");

import gitRouter from "../git";
import { broadcast } from "../../watcher";

const app = () => makeApp(gitRouter, "/api/git");
const post = (path: string, body: object) => request(app()).post(`/api/git/${path}`).send(body);

let repo = "";

beforeEach(() => {
  resetRunner();
  vi.clearAllMocks();
  vi.stubEnv("GIT_LITERAL_PATHSPECS", undefined);
  vi.stubEnv("GIT_OPTIONAL_LOCKS", undefined);
  repo = join(projects.root(), "repo");
  mkdirSync(repo);
});

afterEach(() => {
  vi.unstubAllEnvs();
  for (const fn of Object.values(childProcess)) {
    if (vi.isMockFunction(fn)) expect(fn).not.toHaveBeenCalled();
  }
});

/** Run each write once and answer the call it made, by git subcommand. */
async function runWrites() {
  const bodies: [string, object][] = [
    ["push", { repo }],
    ["commit", { repo, message: "m" }],
    ["checkout", { repo, branch: "feat/x" }],
    ["stage", { repo, files: ["a[1].ts"] }],
  ];
  for (const [path, body] of bodies) expect((await post(path, body)).status, path).toBe(200);
  const only = (command: string) => {
    const calls = callsOf(command);
    expect(calls, command).toHaveLength(1);
    return calls[0];
  };
  return { push: only("push"), commit: only("commit"), checkout: only("checkout"), stage: only("add") };
}

describe("git writes", () => {
  it("writes run without a time limit", async () => {
    const { push, commit, checkout, stage } = await runWrites();
    expect({ push: push.timeout, commit: commit.timeout, checkout: checkout.timeout, stage: stage.timeout }).toEqual({
      push: 0,
      commit: 0,
      checkout: 0,
      stage: 0,
    });
  });

  it("commit, push and checkout add no read settings; stage keeps literal paths", async () => {
    const { push, commit, checkout, stage } = await runWrites();
    for (const call of [push, commit, checkout]) {
      expect(call.env, call.command).not.toHaveProperty("GIT_LITERAL_PATHSPECS");
      expect(call.env, call.command).not.toHaveProperty("GIT_OPTIONAL_LOCKS");
    }
    expect(stage.env.GIT_LITERAL_PATHSPECS).toBe("1");
  });

  it("a failed push answers 500 and does not broadcast", async () => {
    const error = exitError(1, "error: failed to push some refs");
    queueResult("push", error);
    const res = await post("push", { repo });
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error: error.message });
    expect(broadcast).not.toHaveBeenCalled();
  });
});

describe("git fetch", () => {
  it("a fetch that outlives its limit answers 504 and does not broadcast", async () => {
    queueResult("fetch", timeoutError());
    const res = await post("fetch", { repo });
    expect(res.status).toBe(504);
    expect(res.body).toEqual({ error: "git fetch timed out after 60 s" });
    expect(callsOf("fetch").map((c) => c.timeout)).toEqual([60_000]);
    expect(broadcast).not.toHaveBeenCalled();
  });

  it("concurrent fetches of one repo share a single git fetch", async () => {
    let finish = (_: Buffer) => {};
    queueResult("fetch", new Promise<Buffer>((done) => (finish = done)));
    // Counted after body parsing: the route joins a running fetch in the same tick.
    let arrived = 0;
    const counted = express();
    counted.use(express.json(), (_req, _res, next) => {
      arrived++;
      next();
    });
    counted.use("/api/git", gitRouter);
    const fetchRepo = (path: string) => request(counted).post("/api/git/fetch").send({ repo: path });

    const both = Promise.all([fetchRepo(repo), fetchRepo(`${repo}/.`)]);
    await vi.waitFor(() => expect(arrived).toBe(2), { timeout: 4_000 });
    finish(Buffer.alloc(0));
    const [a, b] = await both;
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(a.body.fetchedAt).toEqual(expect.any(Number));
    expect(b.body.fetchedAt).toBe(a.body.fetchedAt);
    expect(callsOf("fetch")).toHaveLength(1);
    expect(broadcast).toHaveBeenCalledTimes(1);
  });
});

describe("git clone", () => {
  it("a clone runs with a 10 minute limit", async () => {
    const path = join(projects.root(), "skills");
    const project = join(projects.dir(), "alpha");
    mkdirSync(project);
    writeFileSync(join(project, "PROJECT.md"), "# alpha\n");
    writeFileSync(join(project, "repos.json"), JSON.stringify([{ name: "skills", path, remote: "https://example.com/skills.git" }]));
    const res = await post("clone", { project: "alpha", repo: "skills", path });
    expect(res.status).toBe(200);
    expect(callsOf("clone").map((c) => c.timeout)).toEqual([10 * 60_000]);
  });
});
