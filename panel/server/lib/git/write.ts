import { realpathSync } from "fs";
import { resolve } from "path";
import { createKeyedSerial } from "../keyedSerial.js";
import { GitInputError, currentBranch } from "./repo.js";
import { NO_TIMEOUT, gitAnsweredNo, gitExitedNonZero, hookEnv, readEnv, runGit } from "./run.js";

export async function stageFiles(cwd: string, files: string[]): Promise<void> {
  // argv after `--`: names are never shell-parsed nor read as options.
  if (files.length) await runGit(["add", "--", ...files], { cwd, timeout: NO_TIMEOUT });
}

export async function commitStaged(cwd: string, message: string): Promise<void> {
  await runGit(["commit", "-m", message], { cwd, env: hookEnv(), timeout: NO_TIMEOUT });
}

/**
 * Pushes run one at a time per repo: when two overlap, git can refuse one ("cannot lock
 * ref"). Queued, not joined like a fetch, as the later one may carry a newer commit.
 */
const pushes = createKeyedSerial();

/**
 * The branch HEAD is on, unborn ones included; "" when detached or unreadable. Never
 * rejects: whatever is wrong with the repo, push itself reports it.
 */
async function headBranch(cwd: string): Promise<string> {
  try {
    const ref = (await runGit(["symbolic-ref", "-q", "HEAD"], { cwd })).toString("utf-8").trim();
    return ref.replace(/^refs\/heads\//, "");
  } catch {
    return "";
  }
}

export async function pushRepo(dir: string): Promise<void> {
  // The real path, so a symlink to the repo waits in the same line and may be repointed meanwhile.
  const cwd = realpathSync(dir);
  const requested = headBranch(cwd);
  await pushes.run(cwd, async () => {
    // A bare push sends the current branch, which a checkout may have changed during the wait.
    const [from, to] = [await requested, await headBranch(cwd)];
    if (from !== to) {
      const name = (branch: string) => branch || "no branch";
      throw new GitInputError(`not pushed: the checkout moved from ${name(from)} to ${name(to)} while this push waited`, 409);
    }
    await runGit(["push"], { cwd, env: hookEnv(), timeout: NO_TIMEOUT });
  });
}

const FETCH_TIMEOUT_MS = 60_000;

export class FetchTimeoutError extends Error {}

/** Fetches running per repo root; a concurrent request joins the one in flight. Resolves to fetchedAt. */
const fetching = new Map<string, Promise<number>>();

async function fetchAll(cwd: string, onFetched: () => void): Promise<number> {
  // No tty to answer a credential, host-key or passphrase prompt: fail instead of hanging.
  const env: NodeJS.ProcessEnv = { ...readEnv(), GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never" };
  // BatchMode only when nothing else picks the ssh command: a repo's own key setup must survive.
  const ownSsh =
    !!env.GIT_SSH_COMMAND ||
    !!env.GIT_SSH ||
    (await runGit(["config", "--get", "core.sshCommand"], { cwd }).then(
      (out) => out.toString("utf-8").trim() !== "",
      (e) => {
        if (!gitExitedNonZero(e)) throw e;
        return false;
      },
    ));
  const ssh = ownSsh ? [] : ["-c", "core.sshCommand=ssh -o BatchMode=yes"];
  try {
    await runGit([...ssh, "fetch", "--all", "--prune"], { cwd, timeout: FETCH_TIMEOUT_MS, env });
  } catch (e: any) {
    if (e?.killed) throw new FetchTimeoutError(`git fetch timed out after ${FETCH_TIMEOUT_MS / 1000} s`);
    throw e;
  }
  onFetched();
  return Date.now();
}

/**
 * Fetch every remote, joining a fetch of the same repo already in flight. `onFetched` runs
 * once per git fetch, before any caller is answered: a joining caller's own is not called.
 */
export function fetchShared(cwd: string, onFetched: () => void): Promise<number> {
  const key = resolve(cwd);
  let run = fetching.get(key);
  if (!run) {
    // Bounded, unlike push: a fetch is a background refresh, and a stuck one would block the next.
    run = fetchAll(cwd, onFetched).finally(() => fetching.delete(key));
    fetching.set(key, run);
  }
  return run;
}

/** Whether the full ref name exists (`git show-ref --verify`); git's other failures throw. */
async function refExists(ref: string, cwd: string): Promise<boolean> {
  try {
    await runGit(["show-ref", "--verify", "--quiet", ref], { cwd });
    return true;
  } catch (e: any) {
    if (gitAnsweredNo(e)) return false;
    throw e;
  }
}

/**
 * With `track`, `branch` is a remote ref (`origin/feat/b`): check out its local twin
 * `feat/b` when one exists (never reset to the remote), else create it tracking the remote.
 */
async function checkoutArgs(branch: string, track: boolean, cwd: string): Promise<string[] | null> {
  // Trailing `--` pins the argument to a branch, never a pathspec.
  if (!track) return ["checkout", branch, "--"];
  const slash = branch.indexOf("/");
  const ref = `refs/remotes/${branch}`;
  if (slash < 0 || !(await refExists(ref, cwd)) || (await isSymref(ref, cwd))) return null;
  const name = branch.slice(slash + 1);
  if (await refExists(`refs/heads/${name}`, cwd)) return ["checkout", name, "--"];
  // The full ref, so a local branch or tag literally named `origin/feat/b` cannot win;
  // git still derives the local name (`feat/b`) from it.
  return ["switch", "--track", ref];
}

/** Whether `ref` is symbolic (`origin/HEAD`), which names no branch of its own to track. */
async function isSymref(ref: string, cwd: string): Promise<boolean> {
  try {
    await runGit(["symbolic-ref", "-q", ref], { cwd });
    return true;
  } catch (e: any) {
    if (gitAnsweredNo(e)) return false;
    throw e;
  }
}

/** Null when `track` names no remote branch. */
export async function checkoutBranch(
  branch: string,
  track: boolean,
  cwd: string,
): Promise<{ branch: string; output: string } | null> {
  const args = await checkoutArgs(branch, track, cwd);
  if (!args) return null;
  const output = (await runGit(args, { cwd, env: hookEnv(), timeout: NO_TIMEOUT })).toString("utf-8");
  const current = await currentBranch(cwd);
  return { branch: current, output: output.trim() };
}
