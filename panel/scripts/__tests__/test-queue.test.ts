import { spawn, spawnSync, type ChildProcess, type SpawnOptions } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { cpus, tmpdir, userInfo } from "node:os";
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

// Lets a test act in the instant after a file is created or appears in the queue
// or is looked at, which no amount of real racing hits reliably. Everything else goes to the real fs.
const hooks = vi.hoisted(() => ({
  afterRename: undefined as ((to: string) => void) | undefined,
  afterLstat: undefined as ((path: string) => void) | undefined,
  afterCreate: undefined as ((path: string) => void) | undefined,
}));
vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  const renameSync: typeof actual.renameSync = (from, to) => {
    actual.renameSync(from, to);
    hooks.afterRename?.(String(to));
  };
  const lstatSync = ((path: string) => {
    const info = actual.lstatSync(path);
    hooks.afterLstat?.(path);
    return info;
  }) as typeof actual.lstatSync;
  // Creating a file by either call.
  const openSync = ((path: string, flags: string | number, ...rest: []) => {
    const fd = actual.openSync(path, flags, ...rest);
    if (flags === "wx") hooks.afterCreate?.(path);
    return fd;
  }) as typeof actual.openSync;
  const writeFileSync: typeof actual.writeFileSync = (file, ...rest) => {
    actual.writeFileSync(file, ...rest);
    if (typeof file === "string") hooks.afterCreate?.(file);
  };
  const mocked = { ...actual, renameSync, lstatSync, openSync, writeFileSync };
  return { ...mocked, default: mocked };
});

const { enterQueue, processStart, queueDir } = await import("../lib/test-queue-turns.mjs");
const { runLimit } = await import("../lib/test-queue-run.mjs");
const { waitReporter } = await import("../test-queue.mjs");

const TEST_DIR = dirname(fileURLToPath(import.meta.url));
const TURNS_URL = pathToFileURL(resolve(TEST_DIR, "../lib/test-queue-turns.mjs")).href;
const RUN_URL = pathToFileURL(resolve(TEST_DIR, "../lib/test-queue-run.mjs")).href;
const SCRIPT = resolve(TEST_DIR, "../../../scripts/pavilio-test-queue");
const MINUTE = 60_000;
const LINUX = process.platform === "linux";
const PID_NAMESPACE = LINUX ? readlinkSync("/proc/self/ns/pid") : undefined;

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
  // Its real path, as children report their directory: TMPDIR may lead through a link.
  root = realpathSync(mkdtempSync(join(tmpdir(), "test-queue-")));
  dir = join(root, "queue", "v1");
});

afterEach(() => {
  hooks.afterRename = undefined;
  hooks.afterLstat = undefined;
  hooks.afterCreate = undefined;
  vi.restoreAllMocks();
  for (const place of places.splice(0)) place.leave();
  for (const child of children.splice(0)) child.kill("SIGKILL");
  // A killed launcher leaves its tests running; its marker says which group they are.
  for (const file of queueFiles()) {
    if (!file.endsWith(".run")) continue;
    const group = JSON.parse(readFileSync(join(dir, file), "utf8")).group?.pid;
    if (group && group !== process.pid) killGroup(group);
  }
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
  // Set by a developer, or by the queue this suite runs in.
  delete env.PAVILIO_TEST_CPUS;
  delete env.PAVILIO_TEST_TIMEOUT;
  delete env.VITEST_MAX_WORKERS;
  return env;
}

const queueFiles = () => (existsSync(dir) ? readdirSync(dir) : []);

function start(command: string, args: string[], options: SpawnOptions = {}): ChildProcess {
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
  return { user: "someone", cwd: "/work/theirs", pid, start, pidNamespace: PID_NAMESPACE };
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

interface Call {
  child: ChildProcess;
  pid: number;
  out: () => string;
  err: () => string;
  /** Exit code, once all output has arrived. */
  code: Promise<number | null>;
}

/** Start a process and collect its output. */
function call(command: string, args: string[], { env = {}, ...options }: SpawnOptions = {}): Call {
  const child = start(command, args, { env: { ...childEnv(), ...env }, stdio: "pipe", ...options });
  let out = "";
  let err = "";
  child.stdout!.on("data", (data) => (out += data));
  child.stderr!.on("data", (data) => (err += data));
  const code = new Promise<number | null>((done) => child.once("close", done));
  return { child, pid: child.pid!, out: () => out, err: () => err, code };
}

/** A process that runs `command` through `runInTurn`; `afterwards` runs right after the call. */
function inTurn(command: string[], options: SpawnOptions & { via?: string[]; afterwards?: string } = {}): Call {
  const { via = [], afterwards = "", ...rest } = options;
  const code = `
    import { runInTurn } from ${JSON.stringify(RUN_URL)};
    const [command, ...args] = process.argv.slice(1);
    const result = runInTurn(command, args, {
      dir: process.env.PAVILIO_TEST_QUEUE_DIR,
      env: process.env,
      cwd: process.env.RUN_IN ?? process.cwd(),
      warn: (line) => console.error("queue: " + line),
      onWait: () => console.error("queue: waiting"),
    });
    ${afterwards}
    process.exit(await result);`;
  const [program, ...args] = [...via, process.execPath, "--input-type=module", "-e", code, "--", ...command];
  return call(program, args, rest);
}

const sh = (script: string) => ["sh", "-c", script];

/** Wait until the process has printed `text`, on stdout unless told otherwise. */
const printed = (run: Call, text: string | RegExp, stream: "out" | "err" = "out") =>
  vi.waitFor(() => expect(run[stream]()).toMatch(text), { timeout: 20_000, interval: 20 });

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
  } catch {
    return false;
  }
  // A zombie is dead, whoever has yet to collect it.
  return !LINUX || !readFileSync(`/proc/${pid}/stat`, "utf8").includes(") Z ");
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
    const valid = marker(process.pid);
    const contents = [
      "{ half a fi",
      "{}",
      "null",
      { ...valid, user: undefined },
      { ...valid, cwd: { toString: null } },
      // Too long, though what is read of it is complete.
      JSON.stringify(valid).padEnd(100_000),
    ];
    for (const content of contents) {
      const path = put(name, content);
      age(path, 45_000);
      expect(await lookOnce()).toMatchObject({ ...WAITS, holder: null });
      age(path, 61_000);
      expect(await lookOnce()).toBe("starts");
    }
  });

  it.each(["link", "FIFO"])("does not read a queue file that turns into a %s", async (kind) => {
    // Its content would count as a live ticket, the old file it replaces does not.
    const live = join(root, "live");
    writeFileSync(live, JSON.stringify(ticket(process.pid)));
    const path = put("1-2.ticket", "{ half");
    age(path, 61_000);
    const writeAfterMs = 10_000;
    hooks.afterLstat = (seen) => {
      if (seen !== path) return;
      hooks.afterLstat = undefined;
      rmSync(path);
      if (kind === "link") {
        symlinkSync(live, path);
      } else {
        expect(spawnSync("mkfifo", [path]).status).toBe(0);
        // A reader that waits for a writer gets one in the end, to fail and not hang this suite.
        const write = `setTimeout(() => fs.writeFileSync(process.argv[1], ""), ${writeAfterMs})`;
        start(process.execPath, ["-e", write, path]);
      }
    };
    const before = performance.now();
    expect(await lookOnce()).toBe("starts");
    expect(performance.now() - before).toBeLessThan(writeAfterMs / 2);
    expect(hooks.afterLstat).toBeUndefined();
  });
});

/** The cores this process may use, by number. */
function ownCores(): number[] {
  const list = /Cpus_allowed_list:\s*(\S+)/.exec(readFileSync("/proc/self/status", "utf8"))![1];
  return parseCores(list);
}

function parseCores(list: string): number[] {
  return list.split(",").flatMap((range) => {
    const [first, last = first] = range.trim().split("-").map(Number);
    return Array.from({ length: last - first + 1 }, (_, i) => first + i);
  });
}

const CORES = LINUX ? ownCores() : [];
/** As the queue decides it: one that is there may still refuse. */
const HAS_TASKSET = LINUX && spawnSync("taskset", ["-c", String(CORES[0]), "true"]).status === 0;

describe("share of the cores", () => {
  /** The cores a grandchild of the queued call ends up on. */
  async function coresOf(env: NodeJS.ProcessEnv = {}, via: string[] = []): Promise<number[]> {
    const run = inTurn(sh(`sh -c 'grep Cpus_allowed_list /proc/self/status; :'; :`), { env, via });
    expect(await run.code).toBe(0);
    return parseCores(run.out().split(":")[1]);
  }

  it.runIf(HAS_TASKSET)("gives the command three quarters of the cores", async () => {
    expect(await coresOf()).toEqual(CORES.slice(0, Math.max(1, Math.floor(CORES.length * 0.75))));
    // Rounded down that would be none.
    expect(await coresOf({}, ["taskset", "-c", String(CORES.at(-1))])).toEqual([CORES.at(-1)]);
  });

  it.runIf(HAS_TASKSET && CORES.length >= 3)("honours PAVILIO_TEST_CPUS", async () => {
    // The caller's own cores need not start at 0 or be neighbours.
    const mine = CORES.filter((_, i) => i % 2 === 0);
    const via = ["taskset", "-c", mine.join(",")];
    expect(await coresOf({ PAVILIO_TEST_CPUS: "2" }, via)).toEqual(mine.slice(0, 2));
    expect(await coresOf({ PAVILIO_TEST_CPUS: "0.5" }, via)).toEqual(mine.slice(0, 1));
    expect(await coresOf({ PAVILIO_TEST_CPUS: "9999" }, via)).toEqual(mine);
  });

  it("sets VITEST_MAX_WORKERS only without taskset", async () => {
    const workers = async (env: NodeJS.ProcessEnv) => {
      const print = "console.log(process.env.VITEST_MAX_WORKERS ?? 'unset')";
      const run = inTurn([process.execPath, "-e", print], { env });
      expect(await run.code).toBe(0);
      return run.out().trim();
    };
    const bin = join(root, "bin");
    mkdirSync(bin);
    if (HAS_TASKSET) expect(await workers({})).toBe("unset");
    expect(await workers({ PATH: bin, PAVILIO_TEST_CPUS: "1" })).toBe("1");
    const available = LINUX ? CORES.length : cpus().length;
    expect(await workers({ PATH: bin })).toBe(String(Math.max(1, Math.floor(available * 0.75))));
    expect(await workers({ PATH: bin, VITEST_MAX_WORKERS: "7" })).toBe("7");
    // One that is there but refuses, as in some containers.
    writeFileSync(join(bin, "taskset"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    expect(await workers({ PATH: bin, PAVILIO_TEST_CPUS: "1" })).toBe("1");
  });

  it("warns about an invalid override and uses the default", async () => {
    const show = `${LINUX ? "grep Cpus_allowed_list /proc/self/status; " : ""}echo "$VITEST_MAX_WORKERS"`;
    const plain = inTurn(sh(show));
    expect(await plain.code).toBe(0);
    expect(plain.err()).toBe("");
    for (const value of ["many", "0", "-3", "Infinity", ""]) {
      const run = inTurn(sh(show), { env: { PAVILIO_TEST_CPUS: value } });
      expect(await run.code).toBe(0);
      expect(run.err()).toContain(`PAVILIO_TEST_CPUS=${JSON.stringify(value)} is not a positive number`);
      expect(run.out()).toBe(plain.out());

      const warnings: string[] = [];
      expect(runLimit({ PAVILIO_TEST_TIMEOUT: value }, (line: string) => warnings.push(line))).toBe(20 * MINUTE);
      expect(warnings).toEqual([expect.stringContaining("PAVILIO_TEST_TIMEOUT")]);
    }
  });
});

describe("run limit", () => {
  it("is 20 minutes unless set, in minutes", () => {
    const warn = () => expect.unreachable("nothing to warn about");
    expect(runLimit({}, warn)).toBe(20 * MINUTE);
    expect(runLimit({ PAVILIO_TEST_TIMEOUT: "1.5" }, warn)).toBe(90_000);
    // A timer cannot wait longer, and would fire at once instead.
    expect(runLimit({ PAVILIO_TEST_TIMEOUT: "1e300" }, warn)).toBe(2 ** 31 - 1);
  });

  it("notes the limit and the test process group in the queue", async () => {
    const run = inTurn(sh("echo $$; read line"));
    await printed(run, "\n");
    const file = queueFiles().find((f) => f.endsWith(".run"))!;
    expect(JSON.parse(readFileSync(join(dir, file), "utf8"))).toMatchObject({
      pid: run.pid,
      group: { pid: Number(run.out()) },
      limitMs: 20 * MINUTE,
    });
    run.child.stdin!.write("go\n");
    expect(await run.code).toBe(0);
  });

  it("stops a run and its children at the limit with exit 124", async () => {
    // Ends with success on SIGTERM, which must not look like a passed run.
    const run = inTurn(sh(`trap 'exit 0' TERM; sleep 300 & echo $!; wait`), {
      env: { PAVILIO_TEST_TIMEOUT: "0.02" },
    });
    expect(await run.code).toBe(124);
    expect(isAlive(Number(run.out()))).toBe(false);
    expect(run.err()).toContain("run limit of 0.02 minutes");
    expect(queueFiles()).toEqual([]);
  });

  it("kills a run that ignores SIGTERM", async () => {
    // The leader ends at SIGTERM, its worker does not: the run is not over yet.
    const run = inTurn(
      sh(`(trap '' TERM; echo worker; exec sleep 300) & echo $!; trap 'echo stopping; exit 0' TERM; wait`),
      { env: { PAVILIO_TEST_TIMEOUT: "0.02" } },
    );
    await printed(run, "stopping");
    const stopping = Date.now();
    const worker = Number(/\d+/.exec(run.out())![0]);
    expect(isAlive(worker)).toBe(true);
    expect(await run.code).toBe(124);
    expect(Date.now() - stopping).toBeGreaterThan(9000);
    expect(isAlive(worker)).toBe(false);
    expect(queueFiles()).toEqual([]);
  });

  it("does not count the time spent waiting", async () => {
    const other = put("1-2.run", marker(process.pid));
    const run = inTurn(sh("exit 7"), { env: { PAVILIO_TEST_TIMEOUT: "0.02" } });
    // One look a second: at the fourth, the limit of 1.2 s is long past.
    await printed(run, /(queue: waiting\n){4}/, "err");
    rmSync(other);
    expect(await run.code).toBe(7);
  });
});

describe("result and signals", () => {
  it("passes exit code and output through unchanged", async () => {
    const run = inTurn(sh(`cat; printf 'no newline'; printf 'to stderr' >&2; exit 7`));
    run.child.stdin!.end("from stdin\n");
    expect(await run.code).toBe(7);
    expect(run.out()).toBe("from stdin\nno newline");
    expect(run.err()).toBe("to stderr");
    expect(queueFiles()).toEqual([]);
  });

  it("does not lose output that is still in the pipe", async () => {
    const size = 1_000_000;
    const run = inTurn(sh(`head -c ${size} /dev/zero | tr '\\0' x`));
    expect(await run.code).toBe(0);
    expect(run.out()).toHaveLength(size);
  });

  it("reports a command killed by a signal as a shell does", async () => {
    expect(await inTurn(sh("kill -KILL $$")).code).toBe(137);
  });

  it("forwards Ctrl-C and leaves the queue", async () => {
    for (const [signal, code] of [["SIGINT", 130], ["SIGTERM", 143], ["SIGHUP", 129], ["SIGQUIT", 131]] as const) {
      // Node and not sh: a shell starts its background jobs deaf to SIGINT.
      const run = inTurn([process.execPath, "-e", `
        const child = require("child_process").spawn("sleep", ["300"]);
        process.on("${signal}", () => { console.log("got it"); process.exit(0); });
        console.log(child.pid);`]);
      await printed(run, "\n");
      run.child.kill(signal);
      expect(await run.code).toBe(code);
      expect(run.out()).toContain("got it");
      expect(isAlive(Number.parseInt(run.out()))).toBe(false);
      expect(queueFiles()).toEqual([]);
    }
  });

  it("passes a second Ctrl-C on and still leaves the queue", async () => {
    const run = inTurn([process.execPath, "-e", `
      let count = 0;
      process.on("SIGINT", () => { console.log("got " + ++count); if (count === 2) process.exit(1); });
      setInterval(() => {}, 1000);
      console.log("ready");`]);
    await printed(run, "ready");
    run.child.kill("SIGINT");
    await printed(run, "got 1");
    expect(queueFiles()).toHaveLength(2);
    run.child.kill("SIGINT");
    expect(await run.code).toBe(130);
    expect(run.out()).toContain("got 2");
    expect(queueFiles()).toEqual([]);
  });

  it("leaves the queue on Ctrl-C while waiting", async () => {
    put("1-2.run", marker(process.pid));
    const run = inTurn(sh("echo started"));
    await printed(run, "waiting", "err");
    run.child.kill("SIGINT");
    expect(await run.code).toBe(130);
    expect(run.out()).toBe("");
    expect(queueFiles()).toEqual(["1-2.run"]);
  });

  it("does not start the command when the signal comes together with the turn", async () => {
    // The queue is free, so the turn is taken before the call returns its promise;
    // the command starts only after that.
    const run = inTurn(sh("echo started"), { afterwards: `process.emit("SIGTERM", "SIGTERM");` });
    expect(await run.code).toBe(143);
    expect(run.out()).toBe("");
    expect(queueFiles()).toEqual([]);
  });

  it("releases the queue when the command does not exist", async () => {
    const missing = inTurn(["no-such-command", "--flag"]);
    expect(await missing.code).toBe(127);
    expect(missing.err()).toBe("queue: command not found: no-such-command\n");
    expect(queueFiles()).toEqual([]);

    const plain = join(root, "plain.txt");
    writeFileSync(plain, "text");
    const denied = inTurn([plain]);
    expect(await denied.code).toBe(126);
    expect(denied.err()).toBe(`queue: cannot execute: ${plain}\n`);

    // Found, but starting it fails once the turn has come.
    const nowhere = inTurn([process.execPath, "-e", ""], { env: { RUN_IN: join(root, "gone") } });
    expect(await nowhere.code).toBe(127);
    expect(nowhere.err()).toContain(process.execPath);
    expect(queueFiles()).toEqual([]);
  });

  it("finds a command relative to the caller's directory", async () => {
    writeFileSync(join(root, "here"), "#!/bin/sh\necho found\n", { mode: 0o755 });
    const run = inTurn(["./here"], { cwd: root });
    expect(await run.code).toBe(0);
    expect(run.out()).toBe("found\n");
  });

  it("explains an unusable queue directory in one line", async () => {
    writeFileSync(join(root, "file"), "");
    const run = inTurn(sh("echo started"), { env: { PAVILIO_TEST_QUEUE_DIR: join(root, "file/v1") } });
    expect(await run.code).toBe(1);
    expect(run.err()).toMatch(/^queue: cannot use the queue directory .*\n$/);
    expect(run.out()).toBe("");
  });
});

describe("pavilio-test-queue", () => {
  const queued = (command: string[], options: SpawnOptions = {}) => call(SCRIPT, command, options);

  /** A queued call that runs until `finish()`. */
  async function occupy(options: SpawnOptions = {}) {
    const run = queued(sh("echo running $$; read line # secret-token"), options);
    await printed(run, "running");
    const finish = async () => {
      run.child.stdin!.write("go\n");
      expect(await run.code).toBe(0);
    };
    return { ...run, group: Number(/\d+/.exec(run.out())![0]), finish };
  }

  async function waiter(command: string[]): Promise<Call> {
    const run = queued(command);
    await printed(run, "waiting", "err");
    return run;
  }

  it("runs three waiting calls in order", async () => {
    const holder = await occupy();
    const log = join(root, "log");
    const waiting: Call[] = [];
    for (const name of ["a", "b", "c"]) waiting.push(await waiter(sh(`echo ${name} >> '${log}'`)));
    expect(waiting.map((run) => /position (\d+)/.exec(run.err())![1])).toEqual(["1", "2", "3"]);
    expect(existsSync(log)).toBe(false);
    await holder.finish();
    expect(await Promise.all(waiting.map((run) => run.code))).toEqual([0, 0, 0]);
    expect(readFileSync(log, "utf8")).toBe("a\nb\nc\n");
    expect(queueFiles()).toEqual([]);
  });

  it("shows who holds the queue without the command line", async () => {
    const holder = await occupy({ cwd: root });
    const next = await waiter(sh("true # other-secret"));
    expect(next.err()).toMatch(/^pavilio-test-queue: .*position 1.*\n$/);
    expect(next.err()).toContain(`${userInfo().username} in ${root}`);
    expect(next.err()).toMatch(/for \d+ s/);
    expect(queueFiles()).toHaveLength(3);
    const files = queueFiles().map((file) => readFileSync(join(dir, file), "utf8"));
    for (const text of [next.err(), ...files]) expect(text).not.toMatch(/secret|echo|true/);
    await holder.finish();
    expect(await next.code).toBe(0);
  });

  it("reports on joining and every 30 s", () => {
    vi.useFakeTimers();
    try {
      const lines: string[] = [];
      const report = waitReporter((line: string) => lines.push(line));
      const holder = { user: "someone", cwd: "/work/\u001b[2Jtheirs", runningMs: 0 };
      const at: number[] = [];
      for (let second = 0; second <= 65; second += 1) {
        const before = lines.length;
        report({ position: 2, holder: { ...holder, runningMs: (120 + second) * 1000 } });
        if (lines.length > before) at.push(second);
        vi.advanceTimersByTime(1000);
      }
      expect(at).toEqual([0, 30, 60]);
      expect(lines[1]).toContain("position 2");
      expect(lines[1]).toContain("for 2 min 30 s");
      // Another account wrote this; it must not control the terminal.
      expect(lines[1]).toContain("someone in /work/?[2Jtheirs");
      waitReporter((line: string) => lines.push(line))({ position: 1, holder: null });
      expect(lines.at(-1)).toContain("position 1");
    } finally {
      vi.useRealTimers();
    }
  });

  it("moves on after a killed waiter", async () => {
    const holder = await occupy();
    const killed = await waiter(sh("echo started"));
    const next = await waiter(sh("echo started"));
    killed.child.kill("SIGKILL");
    await killed.code;
    await holder.finish();
    const free = Date.now();
    await printed(next, "started");
    expect(Date.now() - free).toBeLessThan(5000);
    expect(await next.code).toBe(0);
    expect(killed.out()).toBe("");
  });

  it("moves on after a killed holder", async () => {
    const holder = await occupy();
    const next = await waiter(sh("echo started"));
    holder.child.kill("SIGKILL");
    killGroup(holder.group);
    const free = Date.now();
    await printed(next, "started");
    expect(Date.now() - free).toBeLessThan(5000);
    expect(await next.code).toBe(0);
    expect(queueFiles()).toEqual([]);
  });

  const DIRECT = [{ GITHUB_ACTIONS: "true" }, { PAVILIO_TEST_QUEUE: "off" }, { PAVILIO_TEST_QUEUE_HELD: "1" }];

  it("runs directly in GitHub Actions, when switched off and when nested", async () => {
    put("1-2.run", marker(process.pid)); // would block a queued call
    for (const mode of DIRECT) {
      const env = { ...mode, PAVILIO_TEST_CPUS: "1", PAVILIO_TEST_TIMEOUT: "0.001" };
      const show = `ls "$PAVILIO_TEST_QUEUE_DIR"; echo "[$VITEST_MAX_WORKERS]"; grep Cpus_allowed_list /proc/self/status`;
      // Outlives the limit of 60 ms that a queued call would have.
      const run = queued(sh(`${show}; sleep 0.5; exit 7`), { env });
      expect(await run.code).toBe(7);
      expect(run.err()).toBe(LINUX ? "" : expect.any(String));
      const [files, workers, cores] = run.out().split("\n");
      expect(files).toBe("1-2.run");
      expect(workers).toBe("[]");
      if (LINUX) expect(parseCores(cores.split(":")[1])).toEqual(CORES);

      const missing = queued(["no-such-command"], { env });
      expect(await missing.code).toBe(127);
      expect(missing.err()).toContain("no-such-command");
    }
  });

  it("runs a nested call inside the outer one", async () => {
    const run = queued([SCRIPT, "sh", "-c", `ls "$PAVILIO_TEST_QUEUE_DIR"; exit 7`]);
    expect(await run.code).toBe(7);
    expect(run.out().trim().split("\n")).toHaveLength(2); // the outer call's ticket and marker
    expect(run.err()).toBe("");
  });

  /** Counts the interrupts it gets, and ends `cleanupMs` after the first. */
  const counter = (cleanupMs: number) => [process.execPath, "-e", `
    let count = 0;
    process.on("SIGINT", () => {
      count += 1;
      setTimeout(() => { console.log("got " + count); process.exit(0); }, ${cleanupMs});
    });
    setInterval(() => {}, 1000);
    console.log(process.pid);`];

  it("stops a direct run on Ctrl-C", async () => {
    for (const mode of DIRECT.filter((env) => !env.PAVILIO_TEST_QUEUE_HELD)) {
      const run = queued(counter(300), { env: mode });
      await printed(run, "\n");
      run.child.kill("SIGINT");
      expect(await run.code).toBe(130);
      expect(run.out()).toContain("got 1");
      expect(isAlive(Number.parseInt(run.out()))).toBe(false);
    }
  });

  it("interrupts a nested run once", async () => {
    // Twice would make a test runner skip its cleanup.
    const run = queued([SCRIPT, ...counter(2500)]);
    await printed(run, "\n");
    run.child.kill("SIGINT");
    expect(await run.code).toBe(130);
    expect(run.out()).toContain("got 1\n");
  });

  it("ends a nested run whose launcher alone gets the signal", async () => {
    // The command has to get it too, or nobody would stop the command's own child.
    const command = [process.execPath, "-e", `
      const child = require("child_process").spawn("sleep", ["300"], { detached: true });
      child.on("exit", () => { console.log("cleaned up"); process.exit(0); });
      process.on("SIGINT", () => { console.log("got it"); child.kill(); });
      console.log(child.pid);`];
    const run = queued(command, { env: { PAVILIO_TEST_QUEUE_HELD: "1" } });
    await printed(run, "\n");
    groups.push(Number.parseInt(run.out())); // in case the command does not stop it
    run.child.kill("SIGINT");
    expect(await run.code).toBe(130);
    expect(run.out()).toContain("got it\ncleaned up\n");
    expect(isAlive(Number.parseInt(run.out()))).toBe(false);
  });

  it("stops a nested run at the outer call's limit", async () => {
    const run = queued([SCRIPT, ...sh("sleep 300 & echo $!; wait")], { env: { PAVILIO_TEST_TIMEOUT: "0.03" } });
    expect(await run.code).toBe(124);
    expect(isAlive(Number(run.out()))).toBe(false);
  });

  /** A directory with a `node` that is a shell script. */
  function nodeDir(path: string, script: string): string {
    const bin = join(root, path);
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, "node"), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
    return bin;
  }

  /** A node too old for the queue: it knows its version and fails at everything else. */
  const oldNode = () => nodeDir("old", `[ "$1" = -v ] && echo v14.21.3`);

  /** This suite's node under another path; `ranQueue` tells whether the queue ran on it. */
  function realNode(path: string) {
    const log = join(root, `${path.replaceAll("/", "-")}.log`);
    const bin = nodeDir(path, `echo "$@" >> '${log}'\nexec '${process.execPath}' "$@"`);
    return { dir: bin, ranQueue: () => existsSync(log) && readFileSync(log, "utf8").includes("test-queue.mjs") };
  }

  /**
   * The command in a workspace of its own, on a PATH with only `dirs` and what the
   * script needs: no node, version manager or pin of this machine can be found.
   */
  function isolated(command: string[], dirs: string[], env: NodeJS.ProcessEnv = {}): Call {
    const scripts = join(root, "workspace/scripts");
    mkdirSync(scripts, { recursive: true });
    for (const name of ["pavilio-test-queue", "pm"]) copyFileSync(join(dirname(SCRIPT), name), join(scripts, name));
    symlinkSync(resolve(TEST_DIR, "../.."), join(root, "workspace/panel"));
    const tools = join(root, "tools");
    mkdirSync(tools);
    symlinkSync("/usr/bin/dirname", join(tools, "dirname"));
    return call("/bin/bash", [join(scripts, "pavilio-test-queue"), ...command], {
      env: {
        PATH: [...dirs, tools].join(":"),
        HOME: root,
        NVM_DIR: undefined,
        PNPM_HOME: undefined,
        PAVILIO_NODE_BIN: undefined,
        ...env,
      },
    });
  }

  it("runs on a newer node when the caller's is too old", async () => {
    const newer = realNode("newer");
    const run = isolated(["node", "-v"], [oldNode(), newer.dir]);
    expect(await run.code).toBe(0);
    expect(run.err()).toBe("");
    // The command still gets the caller's.
    expect(run.out()).toBe("v14.21.3\n");
    expect(newer.ranQueue()).toBe(true);
  });

  it("asks the version managers when every node on PATH is too old", async () => {
    const managed = realNode(".nvm/versions/node/v24.0.0/bin");
    const run = isolated(["node", "-v"], [oldNode()]);
    expect(await run.code).toBe(0);
    expect(run.err()).toBe("");
    expect(run.out()).toBe("v14.21.3\n");
    expect(managed.ranQueue()).toBe(true);
  });

  it("prefers the pinned node over others on PATH", async () => {
    const pinned = realNode("pinned");
    const dirs = [oldNode(), realNode("newer").dir, pinned.dir];
    const run = isolated(["node", "-v"], dirs, { PAVILIO_NODE_BIN: pinned.dir });
    expect(await run.code).toBe(0);
    expect(run.out()).toBe("v14.21.3\n");
    expect(pinned.ranQueue()).toBe(true);
  });

  it("says so when there is no node it can run on", async () => {
    const run = isolated(["node", "-v"], [oldNode()]);
    expect(await run.code).toBe(1);
    expect(run.err()).toBe("pavilio-test-queue: needs Node 22 or newer\n");
    expect(run.out()).toBe("");
    expect(queueFiles()).toEqual([]);
  });

  it("keeps the caller's PATH and directory", async () => {
    const { dir: pinned, ranQueue } = realNode("pinned");
    const options = { cwd: root, env: { PAVILIO_NODE_BIN: pinned } };
    const show = sh("pwd; env");
    const direct = call(show[0], show.slice(1), options);
    expect(await direct.code).toBe(0);
    const run = queued(show, options);
    expect(await run.code).toBe(0);
    expect(ranQueue()).toBe(true);
    // `_` and SHLVL are the shells' own.
    const lines = (text: string) => text.split("\n").filter((line) => !/^(_|SHLVL)=/.test(line)).sort();
    const added = lines(run.out()).filter((line) => !/^VITEST_MAX_WORKERS=/.test(line));
    expect(added).toEqual([...lines(direct.out()), "PAVILIO_TEST_QUEUE_HELD=1"].sort());
  });

  it("works through a symlink", async () => {
    const bin = join(root, "my bin");
    mkdirSync(bin);
    symlinkSync(SCRIPT, join(root, "absolute"));
    symlinkSync("../absolute", join(bin, "queue"));
    const run = call("sh", ["-c", "queue pwd"], { cwd: root, env: { PATH: `${bin}:${process.env.PATH}` } });
    expect(await run.code).toBe(0);
    expect(run.err()).toBe("");
    expect(run.out()).toBe(`${root}\n`);
  });

  it("loads its own checkout whatever CDPATH says", async () => {
    mkdirSync(join(root, "other/scripts"), { recursive: true });
    const run = call("scripts/pavilio-test-queue", sh('echo "$CDPATH"'), {
      cwd: resolve(dirname(SCRIPT), ".."),
      env: { CDPATH: join(root, "other") },
    });
    expect(await run.code).toBe(0);
    expect(run.err()).toBe("");
    expect(run.out()).toBe(`${join(root, "other")}\n`);
  });

  it("passes arguments on as they are", async () => {
    const args = ["a b", "", "*", "--", "-t", "$HOME", "it's"];
    const run = queued([process.execPath, "-e", "console.log(JSON.stringify(process.argv.slice(1)))", "--", ...args]);
    expect(await run.code).toBe(0);
    expect(JSON.parse(run.out())).toEqual(args);
  });

  it("prints usage without a command", async () => {
    const run = queued([]);
    expect(await run.code).toBe(2);
    expect(run.err()).toContain("Usage: pavilio-test-queue <command>");
    expect(queueFiles()).toEqual([]);
  });
});

describe("run-tests.mjs", () => {
  /**
   * Pavilio's test script with `args` as the caller's, in a copy of the panel where
   * vitest only prints how it was called. So no mistake in the script can start the
   * real suite from here.
   */
  function runTests(...args: string[]): Call {
    const panel = join(root, "panel");
    const vitest = join(panel, "node_modules/vitest");
    cpSync(resolve(TEST_DIR, "../lib"), join(panel, "scripts/lib"), { recursive: true });
    for (const name of ["run-tests.mjs", "test-queue.mjs"]) {
      copyFileSync(resolve(TEST_DIR, "..", name), join(panel, "scripts", name));
    }
    mkdirSync(vitest, { recursive: true });
    writeFileSync(join(panel, "a.test.ts"), "");
    writeFileSync(
      join(vitest, "vitest.mjs"),
      "console.log(JSON.stringify([process.cwd(), ...process.argv.slice(2)])); process.exit(7);",
    );
    const run = call(process.execPath, [join(panel, "scripts/run-tests.mjs"), "--project=own", "--", ...args]);
    // A direct run has no limit and no marker for afterEach to find it by. The
    // launcher still stops what it started, as long as it gets a signal it can catch.
    const timer = setTimeout(() => run.child.kill("SIGTERM"), 10_000);
    void run.code.then(() => clearTimeout(timer));
    return run;
  }

  async function expectVitest(run: Call, args: string[]) {
    expect(await run.code).toBe(7);
    expect(JSON.parse(run.out())).toEqual([join(root, "panel"), "run", "--project=own", ...args]);
  }

  it("queues a heavy run and returns vitest's exit code", async () => {
    const other = put("1-2.run", marker(process.pid));
    const run = runTests("-t", "name");
    await printed(run, "waiting at position 1", "err");
    expect(run.out()).toBe("");
    rmSync(other);
    await expectVitest(run, ["-t", "name"]);
    expect(queueFiles()).toEqual([]);
  });

  it("starts a run of named files at once, with the files in vitest's reach", async () => {
    put("1-2.run", marker(process.pid)); // would block a queued call
    const run = runTests("--", "-u", "a.test.ts");
    await expectVitest(run, ["--update=all", "a.test.ts"]);
    expect(run.err()).toBe("");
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

  it.each(["queue", "queue/v1"])("refuses a link in place of %s", (component) => {
    const elsewhere = join(root, "elsewhere");
    mkdirSync(elsewhere, { mode: 0o700 });
    const link = join(root, component);
    mkdirSync(dirname(link), { recursive: true });
    symlinkSync(elsewhere, link);
    // With a trailing slash the system would follow the link after all.
    for (const path of [dir, `${dir}/`]) {
      expect(() => enterQueue(path, { cwd: "/", limitMs: MINUTE })).toThrow(`${link} is not a real directory`);
    }
    expect(statSync(elsewhere).mode & 0o7777).toBe(0o700);
    expect(readdirSync(elsewhere)).toEqual([]);
  });

  it("uses one directory when the path leaves a link through `..`", async () => {
    mkdirSync(join(root, "elsewhere/deep"), { recursive: true });
    symlinkSync("elsewhere/deep", join(root, "link"));
    // To the system this is elsewhere/queue/v1, by the text it is queue/v1.
    const place = enterQueue(`${root}/link/../queue/v1`, { cwd: "/", limitMs: MINUTE });
    places.push(place);
    expect(queueFiles()).toHaveLength(1);
    await place.waitForTurn();
    place.leave();
    expect(queueFiles()).toEqual([]);
  });

  it("accepts a link further up, and leaves an existing parent's mode alone", () => {
    mkdirSync(join(root, "real/queue"), { recursive: true, mode: 0o755 });
    symlinkSync("real", join(root, "link"));
    places.push(enterQueue(join(root, "link/queue/v1"), { cwd: "/", limitMs: MINUTE }));
    expect(statSync(join(root, "real/queue/v1")).mode & 0o7777).toBe(0o1777);
    expect(statSync(join(root, "real/queue")).mode & 0o7777).toBe(0o755);
  });

  it("does not touch the target of a link that replaces its new file", () => {
    const target = join(root, "target");
    writeFileSync(target, "private", { mode: 0o600 });
    let swapped = false;
    hooks.afterCreate = (path) => {
      hooks.afterCreate = undefined;
      rmSync(path);
      symlinkSync(target, path);
      swapped = true;
    };
    enter();
    expect(swapped).toBe(true);
    expect(statSync(target).mode & 0o7777).toBe(0o600);
    expect(readFileSync(target, "utf8")).toBe("private");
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

  it("leaves files of other process namespaces alone", async () => {
    // A sandbox or container that shares the directory cannot see the processes
    // outside, so to its calls all of them look dead.
    const pid = await deadPid();
    const seenFromOutside = { ...marker(pid), start: "1", pidNamespace: "pid:[1]" };
    put("1-2.ticket", seenFromOutside);
    put("1-2.run", seenFromOutside);
    const place = enter();
    await place.waitForTurn();
    const own = readdirSync(dir).filter((file) => !file.startsWith("1-2."));
    expect(own).toHaveLength(2);
    for (const file of own) {
      expect(JSON.parse(readFileSync(join(dir, file), "utf8")).pidNamespace).toBe(PID_NAMESPACE);
    }
    place.leave();
    expect(readdirSync(dir).sort()).toEqual(["1-2.run", "1-2.ticket"]);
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
