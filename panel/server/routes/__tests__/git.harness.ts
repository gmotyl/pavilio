/**
 * The fake runner: a stand-in for `runGit` that records every call and answers
 * with queued results, for tests of the panel's own handling. Tests whose result
 * depends on what git prints or does run real git instead.
 *
 *   vi.mock("../../lib/git/run", async (original) => (await import("./git.harness")).fakeRun(await original()));
 */
type RunModule = typeof import("../../lib/git/run");

export interface GitCall {
  /** The git subcommand, after any leading `-c key=value`. */
  command: string;
  args: string[];
  cwd: string;
  /** What git would really get: the caller's value, or the runner's default. */
  env: NodeJS.ProcessEnv;
  timeout: number;
}

type Result = Buffer | Error | Promise<Buffer>;

let calls: GitCall[] = [];
const queued = new Map<string, Result[]>();

/** The real `run` module with only `runGit` replaced. */
export function fakeRun(real: RunModule): RunModule {
  return {
    ...real,
    runGit: async (args, { cwd, env = real.readEnv(), timeout = real.READ_TIMEOUT_MS }) => {
      const command = subcommand(args);
      calls.push({ command, args, cwd, env, timeout });
      const result = queued.get(command)?.shift() ?? Buffer.alloc(0);
      if (result instanceof Error) throw result;
      return result;
    },
  };
}

function subcommand(args: string[]): string {
  let i = 0;
  while (args[i] === "-c") i += 2;
  return args[i];
}

/** Answer the next unanswered `command` with `result`; without one it succeeds with no output. */
export function queueResult(command: string, result: Result): void {
  queued.set(command, [...(queued.get(command) ?? []), result]);
}

export const callsOf = (command: string): GitCall[] => calls.filter((c) => c.command === command);

export function resetRunner(): void {
  calls = [];
  queued.clear();
}

/** What execFile rejects with when git exits with `code`. */
export function exitError(code: number, stderr: string): Error {
  return execFileError(stderr, { code, killed: false, signal: null });
}

/** What execFile rejects with when its `timeout` kills git. */
export function timeoutError(): Error {
  return execFileError("", { code: null, killed: true, signal: "SIGTERM" });
}

function execFileError(stderr: string, outcome: object): Error {
  return Object.assign(new Error(`Command failed: git\n${stderr}`), {
    ...outcome,
    cmd: "git",
    stdout: Buffer.alloc(0),
    stderr: Buffer.from(stderr),
  });
}
