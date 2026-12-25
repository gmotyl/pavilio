import { Router, type Response } from "express";
import { broadcast } from "../watcher.js";
import { cloneLinkedRepo } from "../lib/git/clone.js";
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
import { gitExitedNonZero } from "../lib/git/run.js";
import {
  FetchTimeoutError,
  checkoutBranch,
  commitStaged,
  fetchShared,
  pushRepo,
  stageFiles,
} from "../lib/git/write.js";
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
    await stageFiles(cwd, files);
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
    await commitStaged(cwd, message);
    broadcast({ type: "git-change" });
    res.json({ ok: true });
  } catch (e: any) {
    sendGitError(res, e);
  }
});

// Push
router.post("/push", async (req, res: Res<PushResponse>) => {
  try {
    const body = parseBody(PushRequest, req, res);
    if (body === null) return;
    const dir = getRepoRoot(body?.repo);
    assertRepoDirectory(dir);
    await pushRepo(dir);
    broadcast({ type: "git-change" });
    res.json({ ok: true });
  } catch (e: any) {
    sendGitError(res, e);
  }
});

// Fetch: refresh every remote's tracking refs. With no remote configured git exits 0, so that is a no-op.
router.post("/fetch", async (req, res: Res<FetchResponse>) => {
  try {
    const body = parseBody(FetchRequest, req, res);
    if (body === null) return;
    const cwd = getRepoRoot(body?.repo);
    assertRepoDirectory(cwd);
    try {
      res.json({ ok: true, fetchedAt: await fetchShared(cwd, () => broadcast({ type: "git-change" })) });
    } catch (e: any) {
      if (e instanceof FetchTimeoutError) return res.status(504).json({ error: e.message });
      if (!gitExitedNonZero(e)) throw e;
      return res.status(502).json({ error: String(e.stderr ?? "").trim() || e.message });
    }
  } catch (e: any) {
    sendGitError(res, e);
  }
});

// Clone a linked repo that is missing here
router.post("/clone", async (req, res: Res<CloneResponse>) => {
  try {
    const body = parseBody(CloneRequest, req, res);
    if (!body) return;
    const result = await cloneLinkedRepo(body);
    if ("status" in result) return res.status(result.status).json(result.body);
    broadcast({ type: "git-change" });
    // Repo presence changed; the checkout may sit outside the watched projects dir.
    broadcast({ type: "projects-change" });
    res.json({ ok: true, path: result.path });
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
    const result = await checkoutBranch(branch, track === true, cwd);
    if (!result) return res.status(400).json({ error: "unknown remote branch" });
    broadcast({ type: "git-change" });
    res.json({ ok: true, ...result });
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
