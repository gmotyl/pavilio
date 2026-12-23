/**
 * Runs a heavy test command when no other one runs on this machine, whatever the
 * project or account. Behind `scripts/pavilio-test-queue`.
 *
 *   PAVILIO_TEST_CPUS       cores for the command (default: three quarters of the available ones)
 *   PAVILIO_TEST_TIMEOUT    minutes it may run, waiting not included (default: 20)
 *   PAVILIO_TEST_QUEUE=off  run at once, without a queue, core share or limit
 */

import { realpathSync, writeSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { runDirectly, runInTurn } from "./lib/test-queue-run.mjs";
import { queueDir } from "./lib/test-queue-turns.mjs";

const REPORT_EVERY_MS = 30_000;

/** One line on stderr; stdout belongs to the command. */
function say(line) {
  try {
    writeSync(2, `pavilio-test-queue: ${line}\n`);
  } catch {
    // Whoever read stderr is gone. That must not end a run whose tests go on.
  }
}

function duration(ms) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return seconds < 60 ? `${seconds} s` : `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
}

/** Another account wrote this, so it must not get to control the terminal. */
const printable = (value) => String(value).replace(/\p{Cc}/gu, "?");

/** An `onWait` for `runInTurn`: tells `say` about the wait at once and then every 30 s. */
export function waitReporter(say) {
  let last;
  return ({ position, holder }) => {
    const now = performance.now();
    if (last !== undefined && now - last < REPORT_EVERY_MS) return;
    last = now;
    const running = holder
      ? `running for ${duration(holder.runningMs)}: ${printable(holder.user)} in ${printable(holder.cwd)}`
      : "the next run is about to start";
    say(`waiting at position ${position}, ${running}`);
  };
}

/**
 * Run a command in the test queue, or at once where the queue would only hurt.
 * Resolves to the exit code.
 *
 * @param {string} command
 * @param {string[]} args
 * @param {{ env: NodeJS.ProcessEnv, cwd: string }} options
 * @returns {Promise<number>}
 */
export async function runQueued(command, args, { env, cwd }) {
  const nested = env.PAVILIO_TEST_QUEUE_HELD === "1";
  if (nested || env.PAVILIO_TEST_QUEUE === "off" || env.GITHUB_ACTIONS) {
    return runDirectly(command, args, { env, cwd, nested, warn: say });
  }
  return runInTurn(command, args, { dir: queueDir(env), env, cwd, warn: say, onWait: waitReporter(say) });
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  const [command, ...args] = process.argv.slice(2);
  let code = 2;
  if (command === undefined) {
    say("no command given\nUsage: pavilio-test-queue <command> [args...]");
  } else {
    try {
      code = await runQueued(command, args, { env: process.env, cwd: process.cwd() });
    } catch (error) {
      say(error.message); // such as a current directory that was deleted
      code = 1;
    }
  }
  process.exit(code);
}
