/**
 * One run in the machine-wide test queue: its share of the cores, its time limit,
 * and signals and exit codes that look like a direct call's.
 *
 * The command runs in a process group of its own, so that stopping it also reaches
 * the workers it started, and so that the queue can tell whether any of them live.
 */

import { spawn, spawnSync } from "node:child_process";
import { accessSync, constants as fsConstants, readFileSync, statSync } from "node:fs";
import { constants, cpus } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { enterQueue } from "./test-queue-turns.mjs";

const MINUTE = 60_000;
const DEFAULT_LIMIT_MINUTES = 20;
/** The longest delay a timer takes; a larger one would fire at once. */
const MAX_TIMER_MS = 2 ** 31 - 1;
/** How long a run gets to end by itself before SIGKILL. */
const KILL_AFTER_MS = 10_000;
/** See `nested` in runCommand. Late, but with time left to clean up before SIGKILL. */
const NESTED_SIGNAL_DELAY_MS = 8_000;
/** How long to wait for a killed group. Where nothing reaps orphans it never goes away. */
const GIVE_UP_AFTER_MS = 2_000;
const TIMED_OUT = 124;

/** The number in a variable, or undefined (with a warning) when it is not a usable one. */
function positiveNumber(env, name, warn) {
  const text = env[name];
  if (text === undefined) return undefined;
  const value = Number(text);
  if (Number.isFinite(value) && value > 0) return value;
  warn(`${name}=${JSON.stringify(text)} is not a positive number, using the default`);
  return undefined;
}

/** The run limit in milliseconds. */
export function runLimit(env, warn) {
  const minutes = positiveNumber(env, "PAVILIO_TEST_TIMEOUT", warn) ?? DEFAULT_LIMIT_MINUTES;
  return Math.min(minutes * MINUTE, MAX_TIMER_MS);
}

/** Numbers of the cores this process may use (not always 0..n-1); undefined outside Linux. */
function allowedCores() {
  let status;
  try {
    status = readFileSync("/proc/self/status", "utf8");
  } catch {
    return undefined;
  }
  const list = /^Cpus_allowed_list:\s*(\S+)$/m.exec(status)?.[1];
  return list?.split(",").flatMap((range) => {
    const [first, last = first] = range.split("-").map(Number);
    return Array.from({ length: last - first + 1 }, (_, i) => first + i);
  });
}

/** How to start a command on its share of the cores: words to put before it, and its environment. */
function coreShare(env, warn) {
  const cores = allowedCores();
  const available = cores?.length ?? cpus().length;
  const asked = positiveNumber(env, "PAVILIO_TEST_CPUS", warn) ?? available * 0.75;
  const count = Math.max(1, Math.floor(Math.min(asked, available)));
  if (cores) {
    const pin = ["taskset", "-c", cores.slice(0, count).join(",")];
    // Try it: a taskset that is missing or refuses must not cost the test run.
    const trial = spawnSync(pin[0], [...pin.slice(1), "/bin/sh", "-c", ":"], { env, stdio: "ignore" });
    if (trial.status === 0) return { pin, env };
  }
  return { pin: [], env: { ...env, VITEST_MAX_WORKERS: env.VITEST_MAX_WORKERS ?? String(count) } };
}

/**
 * Why a command cannot start, with a shell's exit code for it, or undefined.
 * Looked up here because behind taskset the error would be taskset's, and because
 * a typo should not have to wait for its turn first.
 */
function findProblem(command, { env, cwd }) {
  const places = command.includes("/")
    ? [command]
    : (env.PATH ?? "/usr/bin:/bin").split(":").map((entry) => join(entry || ".", command));
  let found = false;
  for (const place of places) {
    const path = resolve(cwd, place);
    try {
      const isFile = statSync(path).isFile();
      found = true;
      if (!isFile) continue;
      accessSync(path, fsConstants.X_OK);
      return undefined;
    } catch {
      // not here, or not executable: the next PATH entry may have it
    }
  }
  return found
    ? { code: 126, message: `cannot execute: ${command}` }
    : { code: 127, message: `command not found: ${command}` };
}

const signalCode = (signal) => 128 + constants.signals[signal];

/**
 * Takes over the signals that would end this process, from before it joins the
 * queue until its files are gone. `handler` gets each signal; `first` remembers
 * one that arrives while nobody is listening.
 */
function catchSignals() {
  const caught = { first: undefined, handler: undefined, release: undefined };
  const names = ["SIGINT", "SIGTERM", "SIGHUP", "SIGQUIT"];
  const listener = (signal) => {
    caught.first ??= signal;
    caught.handler?.(signal);
  };
  for (const name of names) process.on(name, listener);
  caught.release = () => {
    for (const name of names) process.off(name, listener);
  };
  return caught;
}

/**
 * Start the command and resolve to its exit code. Without `limitMs` it may run forever.
 *
 * It gets its own process group, except when `nested`: then it stays in the outer
 * call's group, or the outer call could no longer reach it.
 */
function runCommand(command, args, { pin = [], env, cwd, signals, nested = false, limitMs, onStart, warn }) {
  return new Promise((done) => {
    const [program, ...rest] = [...pin, command, ...args];
    const child = spawn(program, rest, {
      env: { ...env, PAVILIO_TEST_QUEUE_HELD: "1" },
      cwd,
      stdio: "inherit", // nothing passes through this process, so nothing can get lost in it
      detached: !nested,
    });
    if (child.pid === undefined) {
      child.once("error", (error) => {
        // Mostly a directory that went away during the wait, which the error does not say.
        warn(`cannot start ${command} in ${cwd}: ${error.message}`);
        done(error.code === "EACCES" ? 126 : 127);
      });
      return;
    }

    let stopCode; // set once the run is being stopped; wins over the command's own code
    let lateSignal;
    let killTimer;
    let killedAt;
    const target = nested ? child.pid : -child.pid;
    /** Signal everything this call started; false when it is gone. */
    const send = (signal) => {
      try {
        process.kill(target, signal);
        return true;
      } catch (error) {
        return error.code === "EPERM";
      }
    };
    const stop = (signal, code) => {
      stopCode ??= code;
      // Usually the outer call has signalled its whole group, the command of a nested
      // one included, and a second Ctrl-C makes a test runner skip its cleanup. So
      // pass the signal on only when the command had time to end and did not: then
      // perhaps nobody but the nested launcher got it.
      if (nested) lateSignal ??= setTimeout(() => send(signal), NESTED_SIGNAL_DELAY_MS);
      else send(signal);
      killTimer ??= setTimeout(() => {
        killedAt = Date.now();
        send("SIGKILL");
      }, KILL_AFTER_MS);
    };

    // A second Ctrl-C is passed on as well: test runners take it as "now".
    signals.handler = (signal) => stop(signal, signalCode(signal));
    let limitTimer;
    if (limitMs !== undefined) {
      limitTimer = setTimeout(() => {
        warn(`stopped at the run limit of ${limitMs / MINUTE} minutes (PAVILIO_TEST_TIMEOUT)`);
        stop("SIGTERM", TIMED_OUT);
      }, limitMs);
    }

    child.once("exit", async (code, signal) => {
      clearTimeout(limitTimer);
      clearTimeout(lateSignal);
      // A stopped run is over when its workers are gone too, not just the leader.
      while (stopCode !== undefined && send(0)) {
        if (killedAt !== undefined && Date.now() - killedAt > GIVE_UP_AFTER_MS) break;
        await sleep(20);
      }
      clearTimeout(killTimer);
      done(stopCode ?? code ?? signalCode(signal));
    });

    onStart?.(child.pid);
  });
}

/**
 * Wait for a turn in the queue in `dir`, run the command, and leave the queue.
 * Resolves to the exit code. `onWait` is `waitForTurn`'s, `warn` takes one line.
 *
 * @param {string} command
 * @param {string[]} args
 * @param {{ dir: string, env: NodeJS.ProcessEnv, cwd: string, warn: (line: string) => void,
 *   onWait?: (waiting: { position: number, holder: { user: string, cwd: string, runningMs: number } | null }) => void }} options
 * @returns {Promise<number>}
 */
export async function runInTurn(command, args, { dir, env, cwd, warn, onWait }) {
  const problem = findProblem(command, { env, cwd });
  if (problem) {
    warn(problem.message);
    return problem.code;
  }
  const limitMs = runLimit(env, warn);
  const share = coreShare(env, warn);
  const signals = catchSignals();
  let place;
  try {
    try {
      place = enterQueue(dir, { cwd, limitMs });
      const interrupted = new Promise((done) => {
        signals.handler = done;
      });
      await Promise.race([place.waitForTurn(onWait), interrupted]);
    } catch (error) {
      warn(`cannot use the queue directory ${dir}: ${error.message}`);
      return 1;
    }
    // Also covers a signal that arrives together with the turn.
    if (signals.first) return signalCode(signals.first);
    return await runCommand(command, args, {
      ...share,
      cwd,
      signals,
      limitMs,
      warn,
      onStart: (pid) => {
        try {
          place.recordRun(pid);
        } catch (error) {
          // The tests already run, and their result matters more than the marker.
          warn(`cannot update the queue directory ${dir}: ${error.message}`);
        }
      },
    });
  } finally {
    try {
      place?.leave();
    } catch (error) {
      warn(`cannot leave the queue directory ${dir}: ${error.message}`);
    }
    signals.release();
  }
}

/**
 * Run the command at once: no queue, no core share, no limit.
 *
 * @param {string} command
 * @param {string[]} args
 * @param {{ env: NodeJS.ProcessEnv, cwd: string, nested: boolean, warn: (line: string) => void }} options
 *   `nested`: a queued call started this one, and stops it with the rest of its run
 * @returns {Promise<number>}
 */
export async function runDirectly(command, args, { env, cwd, nested, warn }) {
  const problem = findProblem(command, { env, cwd });
  if (problem) {
    warn(problem.message);
    return problem.code;
  }
  const signals = catchSignals();
  try {
    return await runCommand(command, args, { env, cwd, nested, signals, warn });
  } finally {
    signals.release();
  }
}
