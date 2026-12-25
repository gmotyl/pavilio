import { lstat, mkdir, mkdtemp, rename, rm, rmdir } from "fs/promises";
import { dirname, join, resolve, sep } from "path";
import type { GitErrorResponse } from "../../../shared/api/git.js";
import { getConfig } from "../../config.js";
import { isLiveProject, readLinkedRepos } from "../discovery.js";
import { gitSafeEnv } from "../gitEnv.js";
import { expandHome } from "../paths.js";
import { runGit } from "./run.js";

const CLONE_TIMEOUT_MS = 10 * 60_000;
// Transports a linked repo may name; anything else (git://, ext::, …) is refused.
// Set in the child env too: an inherited GIT_ALLOW_PROTOCOL would otherwise override the -c allowlist.
const CLONE_PROTOCOLS = "https:ssh:file";
const CLONE_CONFIG = [
  "protocol.allow=never",
  ...CLONE_PROTOCOLS.split(":").map((p) => `protocol.${p}.allow=always`),
  // No tty to answer a host-key or passphrase prompt; GIT_SSH_COMMAND, when set, still wins.
  "core.sshCommand=ssh -o BatchMode=yes",
].flatMap((c) => ["-c", c]);
/** Targets with a clone running; a second request would race the existence check. */
const cloning = new Set<string>();

const exists = (p: string) => lstat(p).then(() => true, () => false);

/** Remove the now-empty dirs from `dir` up to `top` (the first dir this request made); stops at one still in use. */
async function pruneEmpty(dir: string, top: string, self: string): Promise<void> {
  for (let d = dir; d === top || d.startsWith(top + sep); d = dirname(d)) {
    // Another clone may have made `d` its parent and not staged into it yet.
    if ([...cloning].some((t) => t !== self && t.startsWith(d + sep))) return;
    if (!(await rmdir(d).then(() => true, () => false))) return;
  }
}

/**
 * Short client-safe causes, matched against whole stderr lines: the reason must sit where git
 * or ssh puts it (after the quoted remote or path), so words inside either cannot pose as one.
 */
const CLONE_CAUSES: [RegExp, string][] = [
  [/^fatal: transport '[^']*' not allowed$/, "transport not allowed"],
  [
    /^ssh: Could not resolve hostname [^\s:]+: |^ssh: connect to host \S+ port \d+: |^fatal: unable to access '.*': (Could not resolve host|Failed to connect|Couldn't connect|Connection timed out|Resolving timed out)/,
    "remote unreachable",
  ],
  [
    /^[^\s']+: Permission denied \(publickey|^fatal: Authentication failed for '.*'$|^fatal: could not read (Username|Password) for '.*': |^Host key verification failed\.$/,
    "authentication failed",
  ],
  [/^fatal: repository '.*' (not found|does not exist)$|^fatal: '.*' does not appear to be a git repository$|^(ERROR|remote): Repository not found\.?$/, "repository not found"],
];

function cloneCause(e: any): string | undefined {
  if (e?.killed) return "timed out";
  const lines = String(e?.stderr ?? "")
    .split(/\r?\n|\r/)
    .map((l) => l.trim());
  return CLONE_CAUSES.find(([re]) => lines.some((l) => re.test(l)))?.[1];
}

type CloneFailure = { status: number; body: GitErrorResponse };

/**
 * Clone a linked repo that is missing here. The client names one repos.json entry by
 * `{ project, repo, path }`; URL and target both come from that single validated entry,
 * so no caller-chosen URL or path is cloned.
 */
export async function cloneLinkedRepo({ project, repo, path }: {
  project: string;
  repo: string;
  path: string;
}): Promise<{ path: string } | CloneFailure> {
  const { projectsDir } = getConfig();
  if (!isLiveProject(projectsDir, project)) return { status: 404, body: { error: `unknown project: ${project}` } };
  const hits = readLinkedRepos(join(projectsDir, project), project).filter((r) => r.entry.name === repo && r.entry.path === path);
  if (!hits.length) return { status: 404, body: { error: `${project} links no repo named ${repo} at ${path}` } };
  if (hits.length > 1)
    return { status: 409, body: { code: "ambiguous-repo", error: `${project} links ${repo} at ${path} more than once` } };
  const { remote } = hits[0];
  if (!remote) return { status: 409, body: { code: "no-remote", error: `${repo} has no remote in repos.json` } };
  const target = resolve(expandHome(path));
  if (cloning.has(target))
    return { status: 409, body: { code: "clone-in-progress", path: target, error: `${target} is already being cloned` } };
  // Reserved before the first await, so a concurrent request sees it.
  cloning.add(target);
  try {
    if (await exists(target))
      return { status: 409, body: { code: "target-exists", path: target, error: `${target} already exists` } };
    const parent = dirname(target);
    // The first dir mkdir made, if any: pruned again (only while empty) when the clone fails.
    const created = await mkdir(parent, { recursive: true });
    // Cloned privately next to the target and renamed into place, so a failure never leaves a half-made checkout.
    let staging: string | undefined;
    let failure: CloneFailure | undefined;
    // Which step threw: git itself (502) or this disk staging/publishing (500).
    let inGit = false;
    try {
      // Short fixed prefix: a target name near the 255-byte limit must still fit.
      staging = await mkdtemp(join(parent, ".pvc-"));
      // argv after `--`: the URL is never shell-parsed nor read as an option.
      inGit = true;
      await runGit([...CLONE_CONFIG, "clone", "--", remote, staging], {
        cwd: parent,
        env: { ...gitSafeEnv(), GIT_TERMINAL_PROMPT: "0", GIT_ALLOW_PROTOCOL: CLONE_PROTOCOLS },
        timeout: CLONE_TIMEOUT_MS,
      });
      inGit = false;
      if (await exists(target)) failure = { status: 409, body: { code: "target-exists", path: target, error: `${target} already exists` } };
      else {
        await rename(staging, target);
        staging = undefined;
      }
    } catch (e: any) {
      // Fixed facts only: git's output and argv may carry the remote's secrets.
      const cause = inGit ? cloneCause(e) : undefined;
      const status = typeof e?.code === "number" ? `exit ${e.code}` : e?.signal ? `signal ${e.signal}` : String(e?.code ?? "error");
      console.error(`[git] clone of ${project}/${repo} into ${target} failed in ${inGit ? "git" : "staging"}: ${status}, ${cause ?? "unclassified"}`);
      failure = inGit
        ? { status: 502, body: { error: cause ? `git clone failed: ${cause}` : "git clone failed — see server log" } }
        : { status: 500, body: { error: `clone could not be written to ${target}` } };
    }
    if (staging) await rm(staging, { recursive: true, force: true }).catch(() => {});
    if (failure) {
      if (created) await pruneEmpty(parent, created, target);
      return failure;
    }
  } finally {
    cloning.delete(target);
  }
  return { path: target };
}
