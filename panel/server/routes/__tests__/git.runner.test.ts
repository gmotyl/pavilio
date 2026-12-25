import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as childProcess from "child_process";
import express from "express";
import { mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "fs";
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

/** Queue a result for `command` that stays open until the test settles it. */
function holdResult(command: string) {
  let finish = (_: Buffer) => {};
  let fail = (_: Error) => {};
  queueResult(
    command,
    new Promise<Buffer>((resolve, reject) => {
      finish = resolve;
      fail = reject;
    }),
  );
  return { finish, fail };
}

/**
 * An app that counts requests after body parsing. The push and fetch routes start, join
 * or queue their git in that same turn of the event loop, so once a request is counted,
 * its git call is recorded unless the route is holding it back.
 */
function countedApp() {
  let arrived = 0;
  const sent: Promise<unknown>[] = [];
  const counted = express();
  counted.use(express.json(), (_req, _res, next) => {
    arrived++;
    next();
  });
  counted.use("/api/git", gitRouter);
  return {
    // `.then` sends it now; supertest otherwise waits for the first await.
    send: (path: string, repo: string) => {
      const answer = request(counted).post(`/api/git/${path}`).send({ repo }).then((res) => res);
      sent.push(answer);
      return answer;
    },
    arrivals: (n: number) => vi.waitFor(() => expect(arrived).toBe(n), { timeout: 1_800 }),
    /** Every sent request is answered, or a second has passed. */
    drained: async () => {
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([Promise.allSettled(sent), new Promise((done) => (timer = setTimeout(done, 1_000)))]);
      clearTimeout(timer);
    },
  };
}

type Overlap = Pick<ReturnType<typeof countedApp>, "send" | "arrivals"> & { held: ReturnType<typeof holdResult> };

/**
 * Run `test` while the first `command` is held open. Whatever happens in it, the held
 * result is released and the sent requests are answered, so a failure leaves none open.
 * Its own waits and the drain fit the default test limit together.
 */
async function whileHeld(command: string, test: (overlap: Overlap) => Promise<void>) {
  const held = holdResult(command);
  const { send, arrivals, drained } = countedApp();
  try {
    await test({ held, send, arrivals });
  } finally {
    held.finish(Buffer.alloc(0));
    await drained();
  }
}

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

  it("the reads inside a checkout keep the read environment", async () => {
    expect((await post("checkout", { repo, branch: "feat/x" })).status).toBe(200);
    const reads = callsOf("rev-parse");
    expect(reads).not.toHaveLength(0);
    for (const call of reads) expect(call.env.GIT_LITERAL_PATHSPECS, call.args.join(" ")).toBe("1");
  });
});

describe("overlapping pushes", () => {
  it("a second push of one repo starts after the first ends", async () => {
    await whileHeld("push", async ({ held, send, arrivals }) => {
      const first = send("push", repo);
      await arrivals(1);
      const second = send("push", repo);
      await arrivals(2);
      expect(callsOf("push")).toHaveLength(1);

      // The first one failing neither stops the second nor leaks into its answer.
      const error = exitError(1, "error: failed to push some refs");
      held.fail(error);
      const [a, b] = await Promise.all([first, second]);
      expect([a.status, a.body]).toEqual([500, { error: error.message }]);
      expect([b.status, b.body]).toEqual([200, { ok: true }]);
      expect(callsOf("push")).toHaveLength(2);
      expect(broadcast).toHaveBeenCalledTimes(1);
    });
  });

  it("a push through a symlink to the repo waits in the same line", async () => {
    const link = join(projects.root(), "link");
    symlinkSync(repo, link);
    await whileHeld("push", async ({ held, send, arrivals }) => {
      const first = send("push", repo);
      await arrivals(1);
      const second = send("push", link);
      await arrivals(2);
      expect(callsOf("push")).toHaveLength(1);
      held.finish(Buffer.alloc(0));
      expect((await Promise.all([first, second])).map((res) => res.status)).toEqual([200, 200]);
      expect(callsOf("push")).toHaveLength(2);
    });
  });

  it("a queued push answers 409 when the branch was switched while it waited", async () => {
    // Read when each request arrives and again when its turn comes.
    for (const branch of ["feat/a", "feat/a", "feat/a", "feat/b"]) queueResult("symbolic-ref", Buffer.from(`refs/heads/${branch}\n`));
    await whileHeld("push", async ({ held, send, arrivals }) => {
      const first = send("push", repo);
      await arrivals(1);
      const second = send("push", repo);
      await arrivals(2);
      // Two reads for the first push, one for the waiting second.
      expect(callsOf("symbolic-ref")).toHaveLength(3);
      held.finish(Buffer.alloc(0));
      const [a, b] = await Promise.all([first, second]);
      expect([a.status, a.body]).toEqual([200, { ok: true }]);
      expect([b.status, b.body]).toEqual([409, { error: "not pushed: the checkout moved from feat/a to feat/b while this push waited" }]);
      expect(callsOf("push")).toHaveLength(1);
      expect(broadcast).toHaveBeenCalledTimes(1);
    });
  });

  it("a queued push stays in its checkout when the symlink to it is repointed", async () => {
    const other = join(projects.root(), "other");
    mkdirSync(other);
    const link = join(projects.root(), "link");
    symlinkSync(repo, link);
    await whileHeld("push", async ({ held, send, arrivals }) => {
      const first = send("push", repo);
      await arrivals(1);
      const second = send("push", link);
      await arrivals(2);
      rmSync(link);
      symlinkSync(other, link);
      held.finish(Buffer.alloc(0));
      expect((await Promise.all([first, second])).map((res) => res.status)).toEqual([200, 200]);
      expect(callsOf("push").map((c) => c.cwd)).toEqual([realpathSync(repo), realpathSync(repo)]);
    });
  });

  it("a push of another repo does not wait", async () => {
    const other = join(projects.root(), "other");
    mkdirSync(other);
    await whileHeld("push", async ({ held, send, arrivals }) => {
      const first = send("push", repo);
      await arrivals(1);
      const second = send("push", other);
      await arrivals(2);
      expect(callsOf("push")).toHaveLength(2);
      held.finish(Buffer.alloc(0));
      expect((await Promise.all([first, second])).map((res) => res.status)).toEqual([200, 200]);
    });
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
    await whileHeld("fetch", async ({ held, send, arrivals }) => {
      const both = Promise.all([send("fetch", repo), send("fetch", `${repo}/.`)]);
      await arrivals(2);
      held.finish(Buffer.alloc(0));
      const [a, b] = await both;
      expect([a.status, b.status]).toEqual([200, 200]);
      expect(a.body.fetchedAt).toEqual(expect.any(Number));
      expect(b.body.fetchedAt).toBe(a.body.fetchedAt);
      expect(callsOf("fetch")).toHaveLength(1);
      expect(broadcast).toHaveBeenCalledTimes(1);
    });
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
