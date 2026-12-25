import { realpathSync, statSync } from "fs";
import { isAbsolute, join, posix, relative, resolve, sep } from "path";
import { getConfig } from "../../config.js";
import { expandHome } from "../paths.js";
import { gitExitedNonZero, runGit } from "./run.js";

/**
 * The repository directory does not exist on this machine (e.g. a linked repo
 * registered on another host). Thrown before git is spawned, so callers never
 * see a raw `spawn git ENOENT`.
 */
export class RepoMissingError extends Error {
  readonly code = "repo-missing";
  constructor(readonly path: string) {
    super(`Repository not on this machine: ${path}`);
    this.name = "RepoMissingError";
  }
}

export function getRepoRoot(customRepo?: string): string {
  if (customRepo) return resolve(expandHome(customRepo));
  const { projectsDir } = getConfig();
  return resolve(projectsDir, "..");
}

/**
 * Throw RepoMissingError when `path` is not a directory on this machine. Only
 * "nothing there" (ENOENT, ENOTDIR, or an entry that is not a directory) counts
 * as missing; any other stat failure (EACCES, ELOOP, ...) is rethrown so it
 * surfaces as a plain 500 with its real message.
 */
export function assertRepoDirectory(path: string): void {
  let isDir: boolean;
  try {
    isDir = statSync(path).isDirectory();
  } catch (e: any) {
    if (e?.code === "ENOENT" || e?.code === "ENOTDIR") throw new RepoMissingError(path);
    throw e;
  }
  if (!isDir) throw new RepoMissingError(path);
}

/** A caller-supplied ref or path that is invalid or unsafe; answered as `status`. */
export class GitInputError extends Error {
  constructor(
    message: string,
    readonly status = 400,
    /** Machine-readable reason for a client that answers it differently. */
    readonly code?: string,
  ) {
    super(message);
  }
}

// --- Ref-based reads (argv, no shell: refs and paths come straight from the query) ---

/** The repo's top-level dir; every path below is relative to it, whatever subdir `repo` named. */
export async function repoToplevel(repo?: string): Promise<string> {
  const dir = getRepoRoot(repo);
  assertRepoDirectory(dir);
  try {
    return (await runGit(["rev-parse", "--show-toplevel"], { cwd: dir })).toString("utf-8").trim();
  } catch (e) {
    if (!gitExitedNonZero(e)) throw e;
    throw new GitInputError(`not a git working tree: ${dir}`);
  }
}

/** Resolve a ref to a commit sha; a leading `-` would be parsed as an option. */
export async function resolveCommit(ref: string, root: string): Promise<string> {
  if (ref.startsWith("-") || ref.includes("\0")) throw new GitInputError(`invalid ref: ${ref}`);
  try {
    return (await runGit(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], { cwd: root })).toString("utf-8").trim();
  } catch (e) {
    if (!gitExitedNonZero(e)) throw e;
    throw new GitInputError(`unknown ref: ${ref}`);
  }
}

/** base...head as an explicit merge base, so unrelated histories answer 400 rather than 500. */
export async function mergeBase(base: string, head: string, root: string): Promise<string> {
  try {
    return (await runGit(["merge-base", base, head], { cwd: root })).toString("utf-8").trim();
  } catch (e: any) {
    // Also what a shallow clone missing the shared history answers.
    if (e?.code === 1) throw new GitInputError("base and head have no merge base", 400, "no-merge-base");
    throw e;
  }
}

/** Repo-relative POSIX path, or 400 when absolute, escaping the repo, or inside `.git`. */
export function repoRelativePath(raw: string): string {
  if (raw.includes("\0") || isAbsolute(raw) || posix.isAbsolute(raw)) throw new GitInputError("path must be repo-relative");
  // A backslash is a separator only on Windows; on POSIX it is a filename character.
  const norm = posix.normalize(sep === "\\" ? raw.replace(/\\/g, "/") : raw);
  if (norm === "." || norm === ".." || norm.startsWith("../")) throw new GitInputError("path escapes the repo");
  // Case-insensitive: `.GIT` is the same dir on macOS/Windows filesystems.
  if (norm.split("/").some((seg) => seg.toLowerCase() === ".git")) throw new GitInputError("path is inside .git");
  return norm;
}

/** Realpath of an on-disk repo file, or 400 when it lands outside the repo or inside `.git`. */
export function realInRepo(root: string, path: string): string {
  let real: string;
  try {
    real = realpathSync(join(root, path));
  } catch (e: any) {
    if (e?.code === "ENOENT") throw new GitInputError(`${path} not found`, 404);
    throw e;
  }
  // A symlink inside the repo may still point outside it, or into .git.
  const realRoot = realpathSync(root);
  if (!real.startsWith(realRoot + sep)) throw new GitInputError("path escapes the repo");
  if (relative(realRoot, real).split(sep).some((seg) => seg.toLowerCase() === ".git")) {
    throw new GitInputError("path is inside .git");
  }
  return real;
}

/**
 * The checked-out branch's plain name, or `HEAD` when detached. Not `--abbrev-ref`:
 * that answers `heads/v1` when a tag shares the branch's name.
 */
export async function currentBranch(cwd: string): Promise<string> {
  const full = (await runGit(["rev-parse", "--symbolic-full-name", "HEAD"], { cwd })).toString("utf-8").trim();
  return full.startsWith("refs/heads/") ? full.slice("refs/heads/".length) : full;
}
