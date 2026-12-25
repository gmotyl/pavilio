import { execFile } from "child_process";
import { promisify } from "util";
import { gitSafeEnv } from "../gitEnv.js";

const execFileAsync = promisify(execFile);

export const READ_TIMEOUT_MS = 30_000;
/** For writes: hooks and uploads may legitimately take long. */
export const NO_TIMEOUT = 0;
// PR trees and diffs can be large; execFile's 1 MiB default would truncate them.
const MAX_BUFFER = 256 * 1024 * 1024;

export interface RunGitOptions {
  cwd: string;
  env?: NodeJS.ProcessEnv;
  timeout?: number;
}

/**
 * Run git with an argument list (no shell) and resolve to its stdout. Rejects with
 * execFile's error unchanged: `code`, `killed`, `signal`, `stdout` and `stderr` stay
 * readable, the last two as Buffers.
 */
export async function runGit(
  args: string[],
  { cwd, env = readEnv(), timeout = READ_TIMEOUT_MS }: RunGitOptions,
): Promise<Buffer> {
  const { stdout } = await execFileAsync("git", args, {
    cwd,
    env,
    encoding: "buffer",
    maxBuffer: MAX_BUFFER,
    timeout,
  });
  return stdout;
}

/** For commands that take paths from the caller, and for every read. */
export function readEnv(): NodeJS.ProcessEnv {
  const env = gitSafeEnv();
  // git refuses glob or icase next to literal, so an inherited one would fail every read; noglob is moot.
  delete env.GIT_GLOB_PATHSPECS;
  delete env.GIT_NOGLOB_PATHSPECS;
  delete env.GIT_ICASE_PATHSPECS;
  return {
    ...env,
    // Query paths are file names, never globs or `:(exclude)` magic.
    GIT_LITERAL_PATHSPECS: "1",
    // Reads must not take index.lock (status would refresh the index).
    GIT_OPTIONAL_LOCKS: "0",
  };
}

/** For commands that run the repository's hooks, which inherit this environment. */
export function hookEnv(): NodeJS.ProcessEnv {
  return gitSafeEnv();
}

/** git ran and exited non-zero; timeouts, maxBuffer overflow and spawn failures (no git) are not that. */
export function gitExitedNonZero(e: unknown): boolean {
  const { killed, code } = (e ?? {}) as { killed?: boolean; code?: unknown };
  return !killed && typeof code === "number";
}

/**
 * Whether git ran and answered "no" (exit 1), as `show-ref --verify --quiet` does for a
 * missing ref and `symbolic-ref -q` for a plain ref. Exit 128 is fatal (not a repo, bad
 * config) and must surface as that error, never as "no such ref".
 */
export function gitAnsweredNo(e: unknown): boolean {
  return gitExitedNonZero(e) && (e as { code: number }).code === 1;
}
