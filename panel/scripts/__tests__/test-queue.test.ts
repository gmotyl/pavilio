import { spawn, type ChildProcess } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The machine-wide test queue, against a temporary queue directory and real
 * processes. This suite itself runs inside the queue locally and inside GitHub
 * Actions in CI, so every child gets an explicit environment (`childEnv`):
 * inherited queue variables would make the tests pass without testing anything.
 */

// Lets one test act in the instant after a file appears in the queue, which no
// amount of real racing hits reliably. Everything else goes to the real fs.
const hooks = vi.hoisted(() => ({ afterRename: undefined as ((to: string) => void) | undefined }));
vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  const renameSync: typeof actual.renameSync = (from, to) => {
    actual.renameSync(from, to);
    hooks.afterRename?.(String(to));
  };
  return { ...actual, renameSync, default: { ...actual, renameSync } };
});

const { enterQueue, processStart, queueDir } = await import("../lib/test-queue-turns.mjs");

const TEST_DIR = dirname(fileURLToPath(import.meta.url));
const TURNS_URL = pathToFileURL(resolve(TEST_DIR, "../lib/test-queue-turns.mjs")).href;
const MINUTE = 60_000;
const LINUX = process.platform === "linux";

type Place = ReturnType<typeof enterQueue>;
interface Waiting {
  position: number;
  holder: { user: string; cwd: string; runningMs: number } | null;
}

let root: string;
let dir: string;
const children: ChildProcess[] = [];
const groups: number[] = [];
const places: Place[] = [];

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "test-queue-"));
  dir = join(root, "queue", "v1");
});

afterEach(() => {
  hooks.afterRename = undefined;
  vi.restoreAllMocks();
  for (const place of places.splice(0)) place.leave();
  for (const child of children.splice(0)) child.kill("SIGKILL");
  for (const group of groups.splice(0)) killGroup(group);
  rmSync(root, { recursive: true, force: true });
});

function killGroup(pid: number) {
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    // already gone
  }
}

function childEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, PAVILIO_TEST_QUEUE_DIR: dir };
  delete env.PAVILIO_TEST_QUEUE;
  delete env.PAVILIO_TEST_QUEUE_HELD;
  delete env.GITHUB_ACTIONS;
  return env;
}

function start(command: string, args: string[], options: { uid?: number } = {}): ChildProcess {
  const child = spawn(command, args, { env: childEnv(), stdio: ["pipe", "pipe", "inherit"], ...options });
  children.push(child);
  return child;
}

/** A node process that runs `body` with the queue module in scope as `queue`. */
function launcher(body: string, shellPrefix = ""): ChildProcess {
  const code = `
    import { spawn } from "node:child_process";
    import * as queue from ${JSON.stringify(TURNS_URL)};
    const dir = process.env.PAVILIO_TEST_QUEUE_DIR;
    ${body}`;
  return start("sh", ["-c", `${shellPrefix} exec "$0" --input-type=module -e "$1"`, process.execPath, code]);
}

function nextLine(child: ChildProcess): Promise<string> {
  return new Promise((done, fail) => {
    const lines = createInterface({ input: child.stdout! });
    lines.once("line", (line) => {
      done(line);
      lines.close();
    });
    lines.once("close", () => fail(new Error("the process ended without printing a line")));
  });
}

const exited = (child: ChildProcess) => new Promise<void>((done) => child.once("exit", () => done()));

function enter(limitMs = 20 * MINUTE): Place {
  const place = enterQueue(dir, { cwd: "/work/mine", limitMs });
  places.push(place);
  return place;
}

/** Join the queue, look at it once, leave: does the call start, or what does it wait for? */
async function lookOnce(): Promise<"starts" | Waiting> {
  const place = enter();
  try {
    return await new Promise((done, fail) => {
      place.waitForTurn((waiting: Waiting) => done(waiting)).then(() => done("starts"), fail);
    });
  } finally {
    place.leave();
  }
}

const WAITS = { position: expect.any(Number) };

function ticket(pid: number, start: string | null = processStart(pid)) {
  return { user: "someone", cwd: "/work/theirs", pid, start };
}

function marker(pid: number, fields: object = {}) {
  return { ...ticket(pid), group: null, startedAt: Date.now(), limitMs: 20 * MINUTE, ...fields };
}

/** Put a file of another call into the queue. */
function put(name: string, content: object | string): string {
  mkdirSync(dir, { recursive: true });
  const path = join(dir, name);
  writeFileSync(path, typeof content === "string" ? content : JSON.stringify(content));
  return path;
}

function age(path: string, ms: number) {
  const time = new Date(Date.now() - ms);
  utimesSync(path, time, time);
}

async function deadPid(): Promise<number> {
  const child = start("sleep", ["300"]);
  const gone = exited(child);
  child.kill("SIGKILL");
  await gone;
  return child.pid!;
}

describe("turns", () => {
  it("lets the oldest live ticket go first", async () => {
    const [a, b, c] = [enter(), enter(), enter()];
    const order: string[] = [];
    await a.waitForTurn();
    // The youngest starts waiting first, so it is also the first to look again.
    const youngest = c.waitForTurn().then(() => {
      order.push("c");
      c.leave();
    });
    const middle = b.waitForTurn().then(() => {
      order.push("b");
      b.leave();
    });
    a.leave();
    await Promise.all([youngest, middle]);
    expect(order).toEqual(["b", "c"]);
  });

  it("orders tickets of the same millisecond by pid, as numbers", async () => {
    const place = enter();
    const [time, pid] = readdirSync(dir)[0].split(/[-.]/);
    // One digit more is a higher pid, though it sorts first as text.
    const higher = put(`${time}-${10 ** pid.length}.ticket`, ticket(process.pid));
    await place.waitForTurn(() => expect.unreachable("a higher pid must not go first"));
    place.leave();
    rmSync(higher);

    const second = enter();
    const secondTime = readdirSync(dir)[0].split("-")[0];
    // One digit less is a lower pid, though it sorts last as text.
    put(`${secondTime}-${10 ** (pid.length - 1) - 1}.ticket`, ticket(process.pid));
    const waiting = await new Promise<Waiting | "starts">((done, fail) => {
      second.waitForTurn(done).then(() => done("starts"), fail);
    });
    expect(waiting).toMatchObject({ position: 2 });
  });

  it("starts only one of two calls that find the queue free at once", async () => {
    const place = enter();
    const rival = "9999999999999-2.run";
    const own = () => readdirSync(dir).filter((f) => f.endsWith(".run") && f !== rival);
    hooks.afterRename = (to) => {
      if (!to.endsWith(".run")) return;
      hooks.afterRename = undefined;
      put(rival, marker(process.pid));
    };

    let started = false;
    let turn: Promise<void> | undefined;
    const waiting = await new Promise<Waiting>((done, fail) => {
      turn = place.waitForTurn(done).then(() => {
        started = true;
      });
      turn.then(() => fail(new Error("started next to a live marker")), fail);
    });
    expect(waiting.holder).toMatchObject({ user: "someone", cwd: "/work/theirs" });
    expect(own()).toEqual([]);
    expect(started).toBe(false);

    rmSync(join(dir, rival));
    await turn;
    expect(own()).toHaveLength(1);
  });

  it("never overlaps the runs of several processes", async () => {
    // mkdir fails when the directory exists, so an overlap ends a child with an error.
    const busy = JSON.stringify(join(root, "busy"));
    const runs = Array.from({ length: 4 }, () =>
      launcher(`
        import { mkdirSync, rmdirSync } from "node:fs";
        console.log("ready");
        await new Promise((go) => process.stdin.once("data", go));
        const place = queue.enterQueue(dir, { cwd: "/", limitMs: 60000 });
        await place.waitForTurn();
        mkdirSync(${busy});
        await new Promise((done) => setTimeout(done, 100));
        rmdirSync(${busy});
        place.leave();
        process.exit(0);
      `),
    );
    await Promise.all(runs.map(nextLine));
    const codes = runs.map((run) => new Promise((done) => run.once("exit", done)));
    for (const run of runs) run.stdin!.write("go\n");
    expect(await Promise.all(codes)).toEqual([0, 0, 0, 0]);
    expect(readdirSync(dir)).toEqual([]);
  });

  it("tells a waiting call its position and who holds the queue", async () => {
    put("1-2.ticket", ticket(process.pid));
    put("1-2.run", marker(process.pid, { startedAt: Date.now() - 5 * MINUTE }));
    put("2-2.ticket", ticket(process.pid));
    const waiting = (await lookOnce()) as Waiting;
    // The running call is not in line any more: one ticket ahead means second.
    expect(waiting.position).toBe(2);
    expect(waiting.holder).toMatchObject({ user: "someone", cwd: "/work/theirs" });
    expect(waiting.holder!.runningMs).toBeGreaterThanOrEqual(5 * MINUTE);
    expect(waiting.holder!.runningMs).toBeLessThan(6 * MINUTE);
  });

  it("does not take a turn after leaving", async () => {
    put("1-2.run", marker(process.pid));
    const place = enter();
    const turn = new Promise<void>((done, fail) => {
      place.waitForTurn(() => place.leave()).then(done, fail);
    });
    await expect(turn).rejects.toThrow("left the test queue");
    expect(readdirSync(dir)).toEqual(["1-2.run"]);
  });
});

describe("alive or dead", () => {
  it("skips a ticket whose process is gone", async () => {
    const live = start("sleep", ["300"]);
    put("1-2.ticket", ticket(live.pid!));
    expect(await lookOnce()).toMatchObject(WAITS);
    const gone = exited(live);
    live.kill("SIGKILL");
    await gone;
    expect(await lookOnce()).toBe("starts");
  });

  it("treats a reused pid as dead", async () => {
    put("1-2.ticket", ticket(process.pid, "1"));
    put("1-2.run", { ...marker(process.pid), start: "1", group: { pid: process.pid, start: "1" } });
    expect(await lookOnce()).toBe("starts");
  });

  it.runIf(LINUX)("treats a killed process nobody reaped as dead", async () => {
    // The shell starts a child, then becomes a `sleep` that never collects it.
    const parent = start("sh", ["-c", "sleep 0 & echo $!; exec sleep 300"]);
    const pid = Number(await nextLine(parent));
    await vi.waitFor(() => expect(readFileSync(`/proc/${pid}/stat`, "utf8")).toContain(") Z "), 10_000);
    put("1-2.ticket", ticket(pid));
    expect(await lookOnce()).toBe("starts");
  });

  it.runIf(LINUX)("reads the start time of a process with spaces and parentheses in its name", () => {
    const odd = join(root, "a) R 1 (b c");
    // A script runs under its own file name; `read` blocks on the open stdin.
    writeFileSync(odd, "#!/bin/sh\nread line\n", { mode: 0o755 });
    const child = start(odd, []);
    const later = start("sleep", ["300"]);
    expect(readFileSync(`/proc/${child.pid}/stat`, "utf8")).toContain("(a) R 1 (b c)");
    // Bounded by processes started before and after it; any other field is far off.
    expect(Number(processStart(child.pid!))).toBeGreaterThanOrEqual(Number(processStart(process.pid)));
    expect(Number(processStart(child.pid!))).toBeLessThanOrEqual(Number(processStart(later.pid!)));
  });

  it("reads the start time through ps on macOS, whatever the time zone", async () => {
    const pid = await deadPid();
    vi.spyOn(process, "platform", "get").mockReturnValue("darwin");
    vi.stubEnv("TZ", "Asia/Tokyo");
    const tokyo = Date.parse(`${processStart(process.pid)} UTC`);
    vi.stubEnv("TZ", "America/New_York");
    const newYork = Date.parse(`${processStart(process.pid)} UTC`);
    vi.unstubAllEnvs();
    // Linux ps derives the time from the uptime and may be a second off.
    expect(Math.abs(tokyo - (Date.now() - process.uptime() * 1000))).toBeLessThan(5000);
    expect(Math.abs(tokyo - newYork)).toBeLessThanOrEqual(1000);
    expect(processStart(pid)).toBeNull();
  });

  it("counts a process it may not signal as alive", async () => {
    // Root may signal everyone, so there the child drops to a third account first.
    const asRoot = process.geteuid!() === 0;
    const target = asRoot ? start("sleep", ["300"], { uid: 65534 }).pid! : 1;
    chmodSync(root, 0o755);
    put("1-2.ticket", ticket(target));
    chmodSync(dirname(dir), 0o755);
    chmodSync(dir, 0o1777);
    const child = launcher(`
      if (${asRoot}) process.seteuid(65533);
      let refused;
      try { process.kill(${target}, 0); } catch (error) { refused = error.code; }
      const place = queue.enterQueue(dir, { cwd: "/", limitMs: 60000 });
      const say = (word) => { place.leave(); console.log(refused, word); process.exit(0); };
      place.waitForTurn(() => say("waits")).then(() => say("starts"));
    `);
    expect(await nextLine(child)).toBe("EPERM waits");
  });

  /** A launcher that holds the queue with `script` as its test process group. */
  async function holder(script: string, whenReady: string): Promise<{ run: ChildProcess; group: number }> {
    const run = launcher(`
      const place = queue.enterQueue(dir, { cwd: "/work/killed", limitMs: 60000 });
      await place.waitForTurn();
      const tests = spawn("sh", ["-c", ${JSON.stringify(script)}], { detached: true, stdio: "ignore" });
      place.recordRun(tests.pid);
      ${whenReady}
      console.log(tests.pid);
      setInterval(() => {}, 1000);
    `);
    const group = Number(await nextLine(run));
    groups.push(group);
    return { run, group };
  }

  it("keeps the queue held while the tests of a killed launcher run", async () => {
    const { run, group } = await holder("exec sleep 300", "");
    const gone = exited(run);
    run.kill("SIGKILL");
    await gone;
    expect(await lookOnce()).toMatchObject({ position: 1, holder: { cwd: "/work/killed" } });
    killGroup(group);
    await vi.waitFor(async () => expect(await lookOnce()).toBe("starts"), 10_000);
  });

  it("keeps the queue held while any process of the test group runs", async () => {
    // The group leader ends at once and leaves a worker behind.
    const { run, group } = await holder(
      "sleep 300 & exit 0",
      `await new Promise((done) => tests.once("exit", done));`,
    );
    const gone = exited(run);
    run.kill("SIGKILL");
    await gone;
    expect(await lookOnce()).toMatchObject({ holder: { cwd: "/work/killed" } });
    killGroup(group);
    await vi.waitFor(async () => expect(await lookOnce()).toBe("starts"), 10_000);
  });

  it("holds the queue before the test process group is known", async () => {
    const place = enter();
    await place.waitForTurn();
    const file = join(dir, readdirSync(dir).find((f) => f.endsWith(".run"))!);
    expect(JSON.parse(readFileSync(file, "utf8")).group).toBeNull();
    expect(await lookOnce()).toMatchObject({ position: 1, holder: { cwd: "/work/mine" } });
  });

  it("ignores a marker 60 s past its limit", async () => {
    const limitMs = MINUTE;
    const self = { pid: process.pid, start: processStart(process.pid) };
    // The frozen launcher's ticket is still there and its process still exists:
    // it must not keep the queue blocked after its marker stopped counting.
    put("1-2.ticket", ticket(process.pid));
    put("1-2.run", marker(process.pid, { limitMs, group: self, startedAt: Date.now() - limitMs - 45_000 }));
    expect(await lookOnce()).toMatchObject(WAITS);
    put("1-2.ticket", ticket(process.pid));
    put("1-2.run", marker(process.pid, { limitMs, group: self, startedAt: Date.now() - limitMs - 61_000 }));
    expect(await lookOnce()).toBe("starts");
  });

  it.each(["1-2.ticket", "1-2.run"])("ignores an unreadable file after a minute (%s)", async (name) => {
    for (const content of ["{ half a fi", "{}", "null"]) {
      const path = put(name, content);
      age(path, 45_000);
      expect(await lookOnce()).toMatchObject({ ...WAITS, holder: null });
      age(path, 61_000);
      expect(await lookOnce()).toBe("starts");
    }
  });
});

describe("queue directory", () => {
  it("creates a directory every account can use", async () => {
    const child = launcher(
      `
      const place = queue.enterQueue(dir, { cwd: "/", limitMs: 60000 });
      await place.waitForTurn();
      place.recordRun(process.pid);
      console.log("holding");
      setInterval(() => {}, 1000);
    `,
      "umask 077;",
    );
    expect(await nextLine(child)).toBe("holding");
    const mode = (path: string) => (statSync(path).mode & 0o7777).toString(8);
    expect(mode(dir)).toBe("1777");
    // The parent is created too, and a closed parent would lock the others out.
    expect(mode(dirname(dir))).toBe("1777");
    const files = readdirSync(dir);
    expect(files.map((f) => f.split(".")[1]).sort()).toEqual(["run", "ticket"]);
    for (const file of files) expect(mode(join(dir, file))).toBe("644");
  });

  it("repairs the mode of its own directory", () => {
    mkdirSync(dir, { recursive: true });
    chmodSync(dir, 0o700);
    enter();
    expect(statSync(dir).mode & 0o7777).toBe(0o1777);
  });

  it("removes only its own account's dead files", async () => {
    const pid = await deadPid();
    const dead = () => {
      put("1-2.ticket", ticket(pid, "1"));
      put("1-2.run", { ...marker(pid), start: "1" });
      age(put("3-2.tmp", "{ half"), 61_000);
    };
    put("2-2.run", { ...marker(process.pid), startedAt: Date.now() });
    dead();

    // Seen from another account, all of these files belong to somebody else.
    const uid = process.geteuid!();
    const account = vi.spyOn(process, "geteuid" as never).mockReturnValue((uid + 1) as never);
    const foreign = enter();
    foreign.leave();
    expect(readdirSync(dir).sort()).toEqual(["1-2.run", "1-2.ticket", "2-2.run", "3-2.tmp"]);

    account.mockRestore();
    const own = enter();
    own.leave();
    expect(readdirSync(dir)).toEqual(["2-2.run"]);
  });

  it("removes its own files when it finishes", async () => {
    const place = enter();
    await place.waitForTurn();
    place.recordRun(process.pid);
    expect(readdirSync(dir)).toHaveLength(2);
    place.leave();
    expect(readdirSync(dir)).toEqual([]);
  });

  it("falls back to /tmp without a writable /run/lock", () => {
    const lock = join(root, "lock");
    expect(queueDir({}, lock)).toBe("/tmp/pavilio-test-queue/v1");
    mkdirSync(lock);
    // Writable for its owner only: the other accounts would end up in /tmp,
    // so the owner has to go there too or there would be two queues.
    chmodSync(lock, 0o755);
    expect(queueDir({}, lock)).toBe("/tmp/pavilio-test-queue/v1");
    chmodSync(lock, 0o1777);
    expect(queueDir({}, lock)).toBe(join(lock, "pavilio-test-queue/v1"));
    expect(queueDir({ PAVILIO_TEST_QUEUE_DIR: dir }, lock)).toBe(dir);
    expect(existsSync(dir)).toBe(false);
  });
});
