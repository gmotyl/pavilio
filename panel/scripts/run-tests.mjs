/**
 * Behind `pnpm test`, `test:slow` and `test:all`: runs vitest, in the machine-wide
 * test queue unless the caller named test files or asked for watch mode.
 *
 *   node scripts/run-tests.mjs [the script's own vitest arguments] -- [the caller's]
 *
 * pnpm appends the caller's arguments to the script, so the `--` that ends the
 * script in package.json is what tells the two apart.
 */

import { fileURLToPath } from "node:url";
import { isHeavy, vitestArgs } from "./lib/heavy-run.mjs";
import { runQueued } from "./test-queue.mjs";

const panel = fileURLToPath(new URL("..", import.meta.url));
const vitest = fileURLToPath(new URL("../node_modules/vitest/vitest.mjs", import.meta.url));

const args = process.argv.slice(2);
const end = args.includes("--") ? args.indexOf("--") : args.length;
const own = args.slice(0, end);
const callers = args.slice(end + 1);

// Switching the queue off, rather than spawning vitest here, keeps one
// implementation of signals and exit codes for both kinds of run.
const env = isHeavy(callers, panel) ? process.env : { ...process.env, PAVILIO_TEST_QUEUE: "off" };
const code = await runQueued(process.execPath, [vitest, "run", ...own, ...vitestArgs(callers, panel)], { env, cwd: panel });
// Not process.exitCode: after Ctrl-C in the queue its poll timer is still pending.
process.exit(code);
