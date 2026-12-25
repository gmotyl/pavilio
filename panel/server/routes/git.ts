import { Router, type Response } from "express";
import { realpathSync } from "fs";
import { lstat, mkdir, mkdtemp, rename, rm, rmdir } from "fs/promises";
import { dirname, join, resolve, sep } from "path";
import { getConfig } from "../config.js";
import { broadcast } from "../watcher.js";
import { isLiveProject, readLinkedRepos, readRepos } from "../lib/discovery.js";
import {
  changedFiles,
  commitDiff,
  commitFiles,
  commitTree,
  diffAgainstHead,
  getWorkingTreeDiff,
  grepFiles,
  isBinary,
  listBranches,
  listWorktrees,
  logCommits,
  pathDiff,
  readRepoFile,
  statusEntries,
  suggestMessage,
  workingTreeFiles,
} from "../lib/git/read.js";
import {
  GitInputError,
  RepoMissingError,
  assertRepoDirectory,
  currentBranch,
  getRepoRoot,
  mergeBase,
  repoRelativePath,
  repoToplevel,
  resolveCommit,
} from "../lib/git/repo.js";
import { NO_TIMEOUT, gitAnsweredNo, gitExitedNonZero, hookEnv, readEnv, runGit } from "../lib/git/run.js";
import { gitSafeEnv } from "../lib/gitEnv.js";
import { createKeyedSerial } from "../lib/keyedSerial.js";
import { expandHome } from "../lib/paths.js";
import { parseBody } from "../lib/api/parse-body.js";
import {
  CheckoutRequest,
  CloneRequest,
  CommitRequest,
  FetchRequest,
  PushRequest,
  StageRequest,
  type BranchesResponse,
  type BranchResponse,
  type ChangedResponse,
  type CheckoutResponse,
  type CloneResponse,
  type CommitFilesResponse,
  type CommitResponse,
  type DiffRefResponse,
  type DiffResponse,
  type FetchResponse,
  type FileResponse,
  type GitErrorResponse,
  type GrepResponse,
  type LogResponse,
  type PushResponse,
  type ResolveResponse,
  type StageResponse,
  type StatusResponse,
  type SuggestMessageResponse,
  type TreeResponse,
  type WorktreesResponse,
} from "../../shared/api/git.js";

const router = Router();

/** A handler's response: the route's contract type, or an error answer. */
type Res<T> = Response<T | GitErrorResponse>;

/** Answer a route failure: 404 repo-missing for a missing repo, else `status` with the message. */
function sendGitError(res: Response, e: any, status = 500): void {
  if (e instanceof GitInputError) {
    res.status(e.status).json(e.code ? { error: e.message, code: e.code } : { error: e.message });
    return;
  }
  if (e instanceof RepoMissingError) {
    res
      .status(404)
      .json({ code: e.code, path: e.path, error: e.message });
    return;
  }
  res.status(status).json({ error: e?.message ?? String(e) });
}

function queryString(v: unknown): string | undefined {
  return typeof v === "string" && v !== "" ? v : undefined;
}

function requireQuery(v: unknown, name: string): string {
  const s = queryString(v);
  if (s === undefined) throw new GitInputError(`${name} parameter required`);
  return s;
}

function sendTooLarge(res: Response, size: number): void {
  res.status(413).json({ error: "file too large", tooLarge: true, size });
}

function sendText(res: Response, buf: Buffer): void {
  if (isBinary(buf)) {
    res.status(415).json({ error: "binary file", binary: true });
    return;
  }
  res.type("text/plain; charset=utf-8").send(buf.toString("utf-8"));
}

// A ref pinned to its commit sha, so a multi-read view reads one fixed version
router.get("/resolve", async (req, res: Res<ResolveResponse>) => {
  try {
    const root = await repoToplevel(queryString(req.query.repo));
    res.json({ sha: await resolveCommit(requireQuery(req.query.ref, "ref"), root) });
  } catch (e: any) {
    sendGitError(res, e);
  }
});

// Files at a ref, or the working tree (incl. untracked, .gitignore honoured) with status
router.get("/tree", async (req, res: Res<TreeResponse>) => {
  try {
    const root = await repoToplevel(queryString(req.query.repo));
    const ref = queryString(req.query.ref);
    if (!ref) return res.json({ files: await workingTreeFiles(root) });
    const sha = await resolveCommit(ref, root);
    res.json({ files: await commitTree(root, sha) });
  } catch (e: any) {
    sendGitError(res, e);
  }
});

// File content at a ref, or from disk; binary answers 415
router.get("/file", async (req, res: Res<FileResponse>) => {
  try {
    const path = repoRelativePath(requireQuery(req.query.path, "path"));
    const root = await repoToplevel(queryString(req.query.repo));
    const ref = queryString(req.query.ref);
    const file = await readRepoFile(root, path, ref);
    if (file.tooLarge) return sendTooLarge(res, file.size);
    sendText(res, file.buf);
  } catch (e: any) {
    sendGitError(res, e);
  }
});

// Unified diff of one path, base...head (since divergence)
router.get("/diff-ref", async (req, res: Res<DiffRefResponse>) => {
  try {
    const path = repoRelativePath(requireQuery(req.query.path, "path"));
    const root = await repoToplevel(queryString(req.query.repo));
    const base = await resolveCommit(requireQuery(req.query.base, "base"), root);
    const head = await resolveCommit(requireQuery(req.query.head, "head"), root);
    const from = await mergeBase(base, head, root);
    res.type("text/plain; charset=utf-8").send(await pathDiff(root, path, [from, head]));
  } catch (e: any) {
    sendGitError(res, e);
  }
});

// Changed files base...head with name-status and numstat (binary counts as 0/0)
router.get("/changed", async (req, res: Res<ChangedResponse>) => {
  try {
    const root = await repoToplevel(queryString(req.query.repo));
    const base = await resolveCommit(requireQuery(req.query.base, "base"), root);
    const head = await resolveCommit(requireQuery(req.query.head, "head"), root);
    const from = await mergeBase(base, head, root);
    res.json(await changedFiles(root, from, head));
  } catch (e: any) {
    sendGitError(res, e);
  }
});

// Git status
router.get("/status", async (req, res: Res<StatusResponse>) => {
  try {
    const cwd = getRepoRoot(req.query.repo as string | undefined);
    assertRepoDirectory(cwd);
    res.json(await statusEntries(cwd));
  } catch (e: any) {
    sendGitError(res, e);
  }
});

// Diff for a specific file (working tree or specific commit); against=HEAD includes staged changes
router.get("/diff", async (req, res: Res<DiffResponse>) => {
  try {
    const file = req.query.file as string;
    const sha = queryString(req.query.sha);
    const repo = req.query.repo as string | undefined;
    if (!file)
      return res.status(400).json({ error: "file parameter required" });
    const against = queryString(req.query.against);
    if (against !== undefined) {
      if (against !== "HEAD") throw new GitInputError("against must be HEAD");
      return res.json(await diffAgainstHead(file, repo));
    }
    if (sha === undefined) return res.json({ diff: await getWorkingTreeDiff(file, repo) });
    const root = await repoToplevel(repo);
    const commit = await resolveCommit(sha, root);
    res.json({ diff: await commitDiff(root, file, commit) });
  } catch (e: any) {
    sendGitError(res, e);
  }
});

// Commit log
router.get("/log", async (req, res: Res<LogResponse>) => {
  try {
    const cwd = getRepoRoot(req.query.repo as string | undefined);
    assertRepoDirectory(cwd);
    const limit = parseInt(req.query.limit as string) || 30;
    res.json(await logCommits(cwd, limit));
  } catch (e: any) {
    sendGitError(res, e);
  }
});

// Files changed in a specific commit
router.get("/commit-files", async (req, res: Res<CommitFilesResponse>) => {
  try {
    const repo = req.query.repo as string | undefined;
    const root = await repoToplevel(repo);
    const sha = await resolveCommit(requireQuery(req.query.sha, "sha"), root);
    res.json(await commitFiles(root, sha));
  } catch (e: any) {
    sendGitError(res, e);
  }
});

// Stage files
router.post("/stage", async (req, res: Res<StageResponse>) => {
  try {
    const body = parseBody(StageRequest, req, res);
    if (!body) return;
    const { files, repo } = body;
    // Checked once up front: an empty batch spawns no git, yet a missing repo
    // must still answer repo-missing rather than "staged: 0".
    const cwd = getRepoRoot(repo);
    assertRepoDirectory(cwd);
    // argv after `--`: names are never shell-parsed nor read as options.
    if (files.length) await runGit(["add", "--", ...files], { cwd, timeout: NO_TIMEOUT });
    res.json({ ok: true, staged: files.length });
  } catch (e: any) {
    sendGitError(res, e);
  }
});

// Commit
router.post("/commit", async (req, res: Res<CommitResponse>) => {
  try {
    const body = parseBody(CommitRequest, req, res);
    if (!body) return;
    const { message, repo } = body;
    const cwd = getRepoRoot(repo);
    assertRepoDirectory(cwd);
    await runGit(["commit", "-m", message], { cwd, env: hookEnv(), timeout: NO_TIMEOUT });
    broadcast({ type: "git-change" });
    res.json({ ok: true });
  } catch (e: any) {
    sendGitError(res, e);
  }
});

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

// Push
router.post("/push", async (req, res: Res<PushResponse>) => {
  try {
    const body = parseBody(PushRequest, req, res);
    if (body === null) return;
    const dir = getRepoRoot(body?.repo);
    assertRepoDirectory(dir);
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
    broadcast({ type: "git-change" });
    res.json({ ok: true });
  } catch (e: any) {
    sendGitError(res, e);
  }
});

const FETCH_TIMEOUT_MS = 60_000;

class FetchTimeoutError extends Error {}

/** Fetches running per repo root; a concurrent request joins the one in flight. Resolves to fetchedAt. */
const fetching = new Map<string, Promise<number>>();

async function fetchAll(cwd: string): Promise<number> {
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
  broadcast({ type: "git-change" });
  return Date.now();
}

// Fetch: refresh every remote's tracking refs. With no remote configured git exits 0, so that is a no-op.
router.post("/fetch", async (req, res: Res<FetchResponse>) => {
  try {
    const body = parseBody(FetchRequest, req, res);
    if (body === null) return;
    const cwd = getRepoRoot(body?.repo);
    assertRepoDirectory(cwd);
    const key = resolve(cwd);
    let run = fetching.get(key);
    if (!run) {
      // Bounded, unlike push: a fetch is a background refresh, and a stuck one would block the next.
      run = fetchAll(cwd).finally(() => fetching.delete(key));
      fetching.set(key, run);
    }
    try {
      res.json({ ok: true, fetchedAt: await run });
    } catch (e: any) {
      if (e instanceof FetchTimeoutError) return res.status(504).json({ error: e.message });
      if (!gitExitedNonZero(e)) throw e;
      return res.status(502).json({ error: String(e.stderr ?? "").trim() || e.message });
    }
  } catch (e: any) {
    sendGitError(res, e);
  }
});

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

/**
 * Clone a linked repo that is missing here. The client names one repos.json entry by
 * `{ project, repo, path }`; URL and target both come from that single validated entry,
 * so no caller-chosen URL or path is cloned.
 */
router.post("/clone", async (req, res: Res<CloneResponse>) => {
  try {
    const body = parseBody(CloneRequest, req, res);
    if (!body) return;
    const { project, repo, path } = body;
    const { projectsDir } = getConfig();
    if (!isLiveProject(projectsDir, project)) return res.status(404).json({ error: `unknown project: ${project}` });
    const hits = readLinkedRepos(join(projectsDir, project), project).filter((r) => r.entry.name === repo && r.entry.path === path);
    if (!hits.length) return res.status(404).json({ error: `${project} links no repo named ${repo} at ${path}` });
    if (hits.length > 1)
      return res.status(409).json({ code: "ambiguous-repo", error: `${project} links ${repo} at ${path} more than once` });
    const { remote } = hits[0];
    if (!remote) return res.status(409).json({ code: "no-remote", error: `${repo} has no remote in repos.json` });
    const target = resolve(expandHome(path));
    if (cloning.has(target))
      return res.status(409).json({ code: "clone-in-progress", path: target, error: `${target} is already being cloned` });
    // Reserved before the first await, so a concurrent request sees it.
    cloning.add(target);
    try {
      if (await exists(target))
        return res.status(409).json({ code: "target-exists", path: target, error: `${target} already exists` });
      const parent = dirname(target);
      // The first dir mkdir made, if any: pruned again (only while empty) when the clone fails.
      const created = await mkdir(parent, { recursive: true });
      // Cloned privately next to the target and renamed into place, so a failure never leaves a half-made checkout.
      let staging: string | undefined;
      let failure: { status: number; body: GitErrorResponse } | undefined;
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
        return res.status(failure.status).json(failure.body);
      }
    } finally {
      cloning.delete(target);
    }
    broadcast({ type: "git-change" });
    // Repo presence changed; the checkout may sit outside the watched projects dir.
    broadcast({ type: "projects-change" });
    res.json({ ok: true, path: target });
  } catch (e: any) {
    sendGitError(res, e);
  }
});

// Branch info
router.get("/branch", async (req, res: Res<BranchResponse>) => {
  try {
    const cwd = getRepoRoot(req.query.repo as string | undefined);
    assertRepoDirectory(cwd);
    res.json({ branch: await currentBranch(cwd) });
  } catch (e: any) {
    sendGitError(res, e);
  }
});

// Grep within repo files — scoped to specific paths
router.get("/grep", async (req, res: Res<GrepResponse>) => {
  try {
    const q = queryString(req.query.q);
    const repo = req.query.repo as string | undefined;
    const filesParam = queryString(req.query.files); // comma-separated paths
    if (!q) return res.status(400).json({ error: "q parameter required" });
    // Top-level, like /tree and /file: hit paths must open the same file for a subdirectory link.
    const cwd = await repoToplevel(repo);
    const files = filesParam ? filesParam.split(",").filter(Boolean) : [];
    res.json(await grepFiles(cwd, q, files));
  } catch (e: any) {
    sendGitError(res, e);
  }
});

// Checkout branch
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

router.post("/checkout", async (req, res: Res<CheckoutResponse>) => {
  // Rejects a leading `-` (parsed as an option, e.g. --orphan) and a NUL.
  const body = parseBody(CheckoutRequest, req, res);
  if (!body) return;
  const { branch, repo, track } = body;
  // Check the repo before the checkout try: a missing repo is a 404 and any
  // other stat failure (EACCES, ELOOP) a 500, never a 409 checkout conflict.
  try {
    assertRepoDirectory(getRepoRoot(repo));
  } catch (e: any) {
    return sendGitError(res, e);
  }
  try {
    const cwd = getRepoRoot(repo);
    const args = await checkoutArgs(branch, track === true, cwd);
    if (!args) return res.status(400).json({ error: "unknown remote branch" });
    const output = (await runGit(args, { cwd, env: hookEnv(), timeout: NO_TIMEOUT })).toString("utf-8");
    const current = await currentBranch(cwd);
    broadcast({ type: "git-change" });
    res.json({ ok: true, branch: current, output: output.trim() });
  } catch (e: any) {
    if (e instanceof RepoMissingError) return sendGitError(res, e);
    // Git checkout errors (uncommitted changes, etc.) — return the stderr message
    const msg = e.stderr?.toString() || e.message || "Checkout failed";
    res.status(409).json({ error: msg.trim() });
  }
});

// List worktrees
router.get("/worktrees", async (req, res: Res<WorktreesResponse>) => {
  try {
    const cwd = getRepoRoot(req.query.repo as string | undefined);
    assertRepoDirectory(cwd);
    res.json(await listWorktrees(cwd));
  } catch (e: any) {
    sendGitError(res, e);
  }
});

// List branches
router.get("/branches", async (req, res: Res<BranchesResponse>) => {
  try {
    const cwd = getRepoRoot(req.query.repo as string | undefined);
    assertRepoDirectory(cwd);
    res.json(await listBranches(cwd));
  } catch (e: any) {
    sendGitError(res, e);
  }
});

// Suggest commit message based on changed files
router.get("/suggest-message", async (req, res: Res<SuggestMessageResponse>) => {
  try {
    const cwd = getRepoRoot(req.query.repo as string | undefined);
    assertRepoDirectory(cwd);
    res.json({ suggestion: await suggestMessage(cwd) });
  } catch (e: any) {
    sendGitError(res, e);
  }
});

export default router;
