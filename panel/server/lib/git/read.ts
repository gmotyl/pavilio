import { readFileSync, statSync } from "fs";
import { lstat, readFile } from "fs/promises";
import { join } from "path";
import type {
  BranchesResponse,
  ChangedFile,
  CommitFile,
  DiffResponse,
  GrepMatch,
  GrepResponse,
  LogCommit,
  RemoteBranch,
  StatusEntry,
  TreeEntry,
  TreeStatus,
  Worktree,
} from "../../../shared/api/git.js";
import {
  GitInputError,
  assertRepoDirectory,
  currentBranch,
  getRepoRoot,
  realInRepo,
  repoRelativePath,
  repoToplevel,
  resolveCommit,
} from "./repo.js";
import { gitAnsweredNo, gitExitedNonZero, runGit } from "./run.js";

export async function getWorkingTreeDiff(file: string, repo?: string): Promise<string> {
  const cwd = getRepoRoot(repo);
  assertRepoDirectory(cwd);
  const diff = (await runGit(["diff", "--no-ext-diff", "--", file], { cwd })).toString("utf-8");
  if (diff.trim()) return diff;

  const status = (await runGit(["status", "--porcelain", "--", file], { cwd }))
    .toString("utf-8")
    .split("\n")
    .find(Boolean)
    ?.slice(0, 2)
    .trim();

  if (status === "??") {
    // Read the file directly and synthesize an add-diff. Avoids the
    // `git diff --no-index` argument-parsing quirks and works the same
    // whether the file is text or otherwise — the file viewer falls back
    // gracefully for binary content. If the read fails, fall back to
    // git diff --no-index so the user at least gets git's "Binary files
    // differ" message rather than a 500.
    let content: string;
    try {
      content = await readFile(join(cwd, file), "utf-8");
    } catch {
      return noIndexAddDiff(file, cwd);
    }
    return synthesizeAddDiff(file, content);
  }

  if (status?.includes("A")) {
    return (await runGit(["diff", "--no-ext-diff", "--cached", "--", file], { cwd })).toString("utf-8");
  }

  return diff;
}

/** git's own diff of an untracked file. `--no-index` exits 1 when the files differ, with the diff on stdout. */
async function noIndexAddDiff(file: string, cwd: string): Promise<string> {
  try {
    return (await runGit(["diff", "--no-ext-diff", "--no-index", "--", "/dev/null", file], { cwd })).toString("utf-8");
  } catch (e: any) {
    if (gitAnsweredNo(e) && e.stdout?.length) return e.stdout.toString("utf-8");
    throw e;
  }
}

export function synthesizeAddDiff(file: string, content: string): string {
  const lines = content.split("\n");
  // A trailing newline produces an empty last element; don't count it in the
  // hunk header but keep the "\ No newline at end of file" convention off —
  // the file viewer doesn't need it and it'd just add noise.
  const hasTrailingNewline =
    lines.length > 0 && lines[lines.length - 1] === "";
  const bodyLines = hasTrailingNewline ? lines.slice(0, -1) : lines;
  const count = bodyLines.length;
  const header =
    `diff --git a/${file} b/${file}\n` +
    `new file mode 100644\n` +
    `--- /dev/null\n` +
    `+++ b/${file}\n` +
    `@@ -0,0 +1,${count} @@\n`;
  return header + bodyLines.map((l) => `+${l}`).join("\n");
}

function splitZ(buf: Buffer): string[] {
  const parts = buf.toString("utf-8").split("\0");
  if (parts[parts.length - 1] === "") parts.pop();
  return parts;
}

// Same heuristic as git: a NUL in the first 8000 bytes means binary.
export function isBinary(buf: Buffer): boolean {
  return buf.subarray(0, 8000).includes(0);
}

// The viewer renders whole files; past this a read would stall the browser.
const FILE_READ_MAX_BYTES = 2 * 1024 * 1024;

function porcelainStatus(xy: string): TreeStatus {
  if (xy === "??") return "?";
  // Unmerged (UD/DU/AU/UA/UU/AA) keeps a copy on disk; only DD is gone from both sides.
  if (xy === "DD") return "D";
  if (xy.includes("U") || xy === "AA") return "M";
  if (xy.includes("D")) return "D";
  if (xy.includes("R")) return "R";
  if (xy.includes("A")) return "A";
  return xy.trim() ? "M" : null;
}

// git's well-known empty tree per object format: the base for a repo with no commits yet.
const EMPTY_TREE_SHA1 = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
const EMPTY_TREE_SHA256 = "6ef19b41225c5369f1c104d45d8d85efa9b057b53b14b4b9b939dd74decc5321";

async function emptyTree(root: string): Promise<string> {
  const format = (await runGit(["rev-parse", "--show-object-format"], { cwd: root })).toString("utf-8").trim();
  return format === "sha256" ? EMPTY_TREE_SHA256 : EMPTY_TREE_SHA1;
}

/** HEAD's commit, or the empty tree while HEAD is unborn. */
async function headOrEmptyTree(root: string): Promise<string> {
  try {
    return (await runGit(["rev-parse", "--verify", "--quiet", "HEAD^{commit}"], { cwd: root })).toString("utf-8").trim();
  } catch (e) {
    if (!gitExitedNonZero(e)) throw e;
    return emptyTree(root);
  }
}

type Counts = { add: number; del: number };

/** `git diff -z -M --numstat` output keyed by (destination) path; binary counts as 0/0. */
function parseNumstat(buf: Buffer): Map<string, Counts> {
  const counts = new Map<string, Counts>();
  const num = splitZ(buf);
  for (let i = 0; i < num.length; ) {
    // Only the first two tabs separate fields; the path may itself hold tabs.
    const [, add, del, path] = /^([^\t]*)\t([^\t]*)\t([\s\S]*)$/.exec(num[i++]) ?? [];
    // Rename: empty path field, then source and destination entries.
    const key = path === "" ? (i++, num[i++]) : path;
    counts.set(key, { add: Number(add) || 0, del: Number(del) || 0 });
  }
  return counts;
}

// Untracked files are counted from disk only when small enough to read on every listing.
const UNTRACKED_COUNT_MAX_BYTES = 64 * 1024;
// Per listing: a tree full of generated files must not stall the request.
const UNTRACKED_COUNT_MAX_FILES = 500;
const UNTRACKED_COUNT_MAX_TOTAL = 4 * 1024 * 1024;

type CountBudget = { files: number; bytes: number; spent: boolean };

/** Line count of an untracked file, or undefined when unreadable, too big or past the budget. */
async function untrackedCounts(root: string, path: string, budget: CountBudget): Promise<Counts | undefined> {
  if (budget.spent) return undefined;
  if (budget.files >= UNTRACKED_COUNT_MAX_FILES) {
    budget.spent = true;
    return undefined;
  }
  budget.files++;
  try {
    const abs = join(root, path);
    const st = await lstat(abs);
    if (!st.isFile() || st.size > UNTRACKED_COUNT_MAX_BYTES) return undefined;
    if (budget.bytes + st.size > UNTRACKED_COUNT_MAX_TOTAL) {
      budget.spent = true;
      return undefined;
    }
    budget.bytes += st.size;
    const buf = await readFile(abs);
    if (isBinary(buf)) return { add: 0, del: 0 };
    const text = buf.toString("utf-8");
    const lines = text.split("\n").length - (text.endsWith("\n") || text === "" ? 1 : 0);
    return { add: lines, del: 0 };
  } catch {
    return undefined;
  }
}

export async function workingTreeFiles(root: string): Promise<TreeEntry[]> {
  const status = new Map<string, TreeStatus>();
  const entries = splitZ(await runGit(["status", "--porcelain=v1", "-z", "-uall"], { cwd: root }));
  for (let i = 0; i < entries.length; i++) {
    const xy = entries[i].slice(0, 2);
    status.set(entries[i].slice(3), porcelainStatus(xy));
    // -z renames/copies (either column) carry the source path as the next entry.
    if (xy.includes("R") || xy.includes("C")) i++;
  }
  // -c keeps unstaged deletions listed; staged ones only come from status.
  const paths = new Set(splitZ(await runGit(["ls-files", "-z", "-co", "--exclude-standard"], { cwd: root })));
  for (const p of status.keys()) paths.add(p);
  const counts = status.size
    ? parseNumstat(await runGit(["diff", "-z", "-M", "--numstat", await headOrEmptyTree(root)], { cwd: root }))
    : new Map<string, Counts>();
  const budget: CountBudget = { files: 0, bytes: 0, spent: false };
  const out: TreeEntry[] = [];
  // Sequential so the budget is spent in listing order.
  for (const path of [...paths].sort()) {
    const st = status.get(path) ?? null;
    if (!st) {
      out.push({ path, status: st });
      continue;
    }
    const c = st === "?" ? await untrackedCounts(root, path, budget) : (counts.get(path) ?? { add: 0, del: 0 });
    out.push(c ? { path, status: st, ...c } : { path, status: st });
  }
  return out;
}

/** Every file at a commit. */
export async function commitTree(root: string, sha: string): Promise<TreeEntry[]> {
  return splitZ(await runGit(["ls-tree", "-r", "-z", "--name-only", sha], { cwd: root })).map((path) => ({
    path,
    status: null,
  }));
}

type FileRead = { tooLarge: true; size: number } | { tooLarge: false; buf: Buffer };

/** A file's bytes at `ref`, or from disk without one; only its size when too large to show. */
export async function readRepoFile(root: string, path: string, ref?: string): Promise<FileRead> {
  if (ref) {
    const sha = await resolveCommit(ref, root);
    const object = `${sha}:${path}`;
    let size: number;
    try {
      // A tree is not a blob; size first so a huge blob is never buffered.
      if ((await runGit(["cat-file", "-t", object], { cwd: root })).toString("utf-8").trim() !== "blob") throw new GitInputError(`${path} not found at ${ref}`, 404);
      size = Number((await runGit(["cat-file", "-s", object], { cwd: root })).toString("utf-8").trim());
    } catch (e) {
      if (e instanceof GitInputError || !gitExitedNonZero(e)) throw e;
      throw new GitInputError(`${path} not found at ${ref}`, 404);
    }
    if (size > FILE_READ_MAX_BYTES) return { tooLarge: true, size };
    // cat-file blob: raw bytes (no textconv).
    return { tooLarge: false, buf: await runGit(["cat-file", "blob", object], { cwd: root }) };
  }
  let real: string;
  try {
    real = realInRepo(root, path);
  } catch (e) {
    // Any unreadable path (dangling link, permission) reads as missing.
    if (e instanceof GitInputError && e.status === 400) throw e;
    throw new GitInputError(`${path} not found`, 404);
  }
  const st = statSync(real);
  if (!st.isFile()) throw new GitInputError(`${path} is not a file`, 404);
  if (st.size > FILE_READ_MAX_BYTES) return { tooLarge: true, size: st.size };
  return { tooLarge: false, buf: readFileSync(real) };
}

/** Where `path` was renamed from in `git diff -M <revs>`, if it was. */
async function renameSource(root: string, path: string, revs: string[]): Promise<string | undefined> {
  const ns = splitZ(await runGit(["diff", "-z", "-M", "--name-status", ...revs], { cwd: root }));
  for (let i = 0; i < ns.length; ) {
    const code = ns[i++].charAt(0);
    if (code !== "R" && code !== "C") {
      i++;
      continue;
    }
    const [src, dst] = [ns[i++], ns[i++]];
    if (code === "R" && dst === path) return src;
  }
  return undefined;
}

/**
 * Unified diff of one path over `revs`. A pathspec of just the destination hides
 * a rename's source from detection, so an added file is retried with its source.
 * Context is pinned at three lines (git's and GitHub's default): a user's
 * `diff.context` must not drop the unchanged lines review comments anchor to.
 */
export async function pathDiff(root: string, path: string, revs: string[]): Promise<string> {
  const base = ["diff", "--no-color", "--no-ext-diff", "-M", "-U3", ...revs, "--"];
  const diff = (await runGit([...base, path], { cwd: root })).toString("utf-8");
  if (!/^new file mode /m.test(diff)) return diff;
  const src = await renameSource(root, path, revs);
  return src ? (await runGit([...base, src, path], { cwd: root })).toString("utf-8") : diff;
}

export async function changedFiles(root: string, from: string, head: string): Promise<ChangedFile[]> {
  const files: ChangedFile[] = [];
  const ns = splitZ(await runGit(["diff", "-z", "-M", "--name-status", from, head], { cwd: root }));
  for (let i = 0; i < ns.length; ) {
    const code = ns[i++].charAt(0);
    // Rename/copy: source then destination; the row is keyed by destination.
    const path = code === "R" || code === "C" ? (i++, ns[i++]) : ns[i++];
    const status = code === "A" || code === "D" || code === "R" ? code : "M";
    files.push({ path, status, add: 0, del: 0 });
  }

  const counts = parseNumstat(await runGit(["diff", "-z", "-M", "--numstat", from, head], { cwd: root }));
  for (const f of files) Object.assign(f, counts.get(f.path));
  return files;
}

export async function statusEntries(cwd: string): Promise<StatusEntry[]> {
  // -uall expands untracked directories into their individual files;
  // without it a new dir arrives as a single "?? dir/" entry. -z gives
  // literal (unquoted) paths and the rename source as its own entry.
  const entries = splitZ(await runGit(["status", "--porcelain=v1", "-z", "-uall"], { cwd }));
  const files: StatusEntry[] = [];
  for (let i = 0; i < entries.length; i++) {
    const xy = entries[i].slice(0, 2);
    const file: StatusEntry = { status: xy.trim(), path: entries[i].slice(3) };
    if (xy.includes("R") || xy.includes("C")) file.from = entries[++i];
    files.push(file);
  }
  return files;
}

// Larger untracked files get a marker instead of a synthesized diff.
const UNTRACKED_DIFF_MAX_BYTES = 1024 * 1024;

/** Working tree vs HEAD (staged + unstaged); untracked files as a synthesized add. */
export async function diffAgainstHead(file: string, repo?: string): Promise<DiffResponse> {
  const path = repoRelativePath(file);
  const root = await repoToplevel(repo);
  const base = await headOrEmptyTree(root);
  const diff = await pathDiff(root, path, [base]);
  if (diff.trim()) return { diff };
  // -uall: listing forces it too, so status.showUntrackedFiles=no must not hide the file here.
  const status = (await runGit(["status", "--porcelain=v1", "-z", "-uall", "--", path], { cwd: root })).toString("utf-8");
  if (!status.startsWith("??")) return { diff };
  const real = realInRepo(root, path);
  const st = statSync(real);
  if (!st.isFile()) throw new GitInputError(`${path} is not a file`, 404);
  if (st.size > UNTRACKED_DIFF_MAX_BYTES) return { diff: "", tooLarge: true, size: st.size };
  const buf = readFileSync(real);
  if (isBinary(buf)) return { diff: "", binary: true };
  return { diff: synthesizeAddDiff(path, buf.toString("utf-8")) };
}

/**
 * A commit's first parent (merges diff against it), or the empty tree for a root
 * commit. A shallow boundary has a parent that is just not here: 409, never "added everything".
 */
async function commitParent(sha: string, root: string): Promise<string> {
  try {
    return (await runGit(["rev-parse", "--verify", "--quiet", `${sha}^1`], { cwd: root })).toString("utf-8").trim();
  } catch (e) {
    if (!gitExitedNonZero(e)) throw e;
    const raw = (await runGit(["cat-file", "commit", sha], { cwd: root })).toString("utf-8");
    const header = raw.slice(0, raw.indexOf("\n\n"));
    if (/^parent /m.test(header)) throw new GitInputError(`parent of ${sha} is not in this shallow clone`, 409);
    return emptyTree(root);
  }
}

/** What a commit did to one path. */
export async function commitDiff(root: string, file: string, commit: string): Promise<string> {
  // Rename-aware, like /diff-ref: a renamed file is not shown as wholly added.
  return pathDiff(root, file, [await commitParent(commit, root), commit]);
}

/** A git repository whose HEAD names no commit yet (before the first commit). */
async function unbornHead(cwd: string): Promise<boolean> {
  const ok = async (args: string[]) => {
    try {
      await runGit(args, { cwd });
      return true;
    } catch (e) {
      // A timeout or a failed spawn is no answer about HEAD.
      if (!gitExitedNonZero(e)) throw e;
      return false;
    }
  };
  return (await ok(["rev-parse", "--git-dir"])) && !(await ok(["rev-parse", "--verify", "-q", "HEAD"]));
}

export async function logCommits(cwd: string, limit: number): Promise<LogCommit[]> {
  let raw: string;
  try {
    raw = (await runGit(["log", "--format=%H%x1f%h%x1f%s%x1f%an%x1f%ai", "-n", String(limit)], { cwd })).toString("utf-8");
  } catch (e) {
    // Before the first commit HEAD is unborn: that's an empty history, not a failure.
    if (!gitExitedNonZero(e) || !(await unbornHead(cwd))) throw e;
    raw = "";
  }
  return raw
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line): LogCommit => {
      const [sha, shortSha, message, author, date] = line.split("\x1f");
      return { sha, shortSha, message, author, date };
    });
}

export async function commitFiles(root: string, sha: string): Promise<CommitFile[]> {
  // Against the first parent, as /diff does: a merge lists what it brought in, not nothing.
  // -z: literal paths, not core.quotePath-escaped ones the blob/diff reads cannot open.
  const ns = splitZ(await runGit(["diff-tree", "-z", "-r", "--name-status", await commitParent(sha, root), sha], { cwd: root }));
  const files: CommitFile[] = [];
  for (let i = 0; i + 1 < ns.length; i += 2) files.push({ status: ns[i].charAt(0), path: ns[i + 1] });
  return files;
}

export async function grepFiles(cwd: string, q: string, files: string[]): Promise<GrepResponse> {
  // argv: `-e` keeps a leading `-` a pattern, `--` keeps names paths; no shell sees either.
  // --untracked: the tree lists non-ignored untracked files, so search them too (.gitignore honoured).
  const args = ["grep", "-rn", "-z", "--untracked", "--color=never", "-e", q, ...(files.length ? ["--", ...files] : [])];
  let raw = "";
  try {
    raw = (await runGit(args, { cwd })).toString("utf-8");
  } catch (e: any) {
    // git grep exits 1 when nothing matches
    if (gitExitedNonZero(e) && e.code === 1) return [];
    throw e;
  }
  // -z: `path\0line\0text`, path verbatim (no quoting, colons stay literal).
  const byFile = new Map<string, GrepMatch[]>();
  for (const line of raw.split("\n").filter(Boolean)) {
    const [path, lineNum, ...rest] = line.split("\0");
    if (!path || !/^\d+$/.test(lineNum ?? "")) continue;
    const text = rest.join("\0");
    if (!byFile.has(path)) byFile.set(path, []);
    const matches = byFile.get(path)!;
    if (matches.length < 3)
      matches.push({ line: +lineNum, text: text.trim() });
  }
  return [...byFile.entries()]
    .slice(0, 50)
    .map(([path, matches]) => ({
      relativePath: path,
      project: "",
      matches,
    }));
}

export async function listWorktrees(cwd: string): Promise<Worktree[]> {
  const raw = (await runGit(["worktree", "list", "--porcelain"], { cwd })).toString("utf-8");
  // Parse porcelain output into [{path, head, branch}]
  const worktrees: Worktree[] = [];
  let current: Partial<Worktree> = {};
  for (const line of raw.split("\n")) {
    if (line.startsWith("worktree ")) {
      if (current.path) worktrees.push({ path: current.path, head: current.head ?? "", branch: current.branch ?? null });
      current = { path: line.slice("worktree ".length).trim() };
    } else if (line.startsWith("HEAD ")) {
      current.head = line.slice("HEAD ".length).trim();
    } else if (line.startsWith("branch ")) {
      const ref = line.slice("branch ".length).trim();
      if (ref.startsWith("refs/heads/")) {
        current.branch = ref.slice("refs/heads/".length);
      } else if (ref.startsWith("refs/remotes/")) {
        current.branch = ref.slice("refs/remotes/".length);
      } else {
        current.branch = ref || null;
      }
    } else if (line.trim() === "detached") {
      current.branch = null;
    }
  }
  if (current.path) worktrees.push({ path: current.path, head: current.head ?? "", branch: current.branch ?? null });
  return worktrees;
}

/**
 * Local heads, and remote branches without a local twin (symbolic refs such as origin/HEAD dropped).
 * `lstrip=2`, not `short`: `short` prefixes `heads/` or `remotes/` when a tag shares the name.
 */
async function listLocalAndRemote(cwd: string): Promise<{ local: string[]; remote: RemoteBranch[] }> {
  const lines = async (args: string[]) => (await runGit(args, { cwd })).toString("utf-8").split("\n").filter(Boolean);
  const local = await lines(["for-each-ref", "refs/heads", "--format=%(refname:lstrip=2)"]);
  const localSet = new Set(local);
  const remote: RemoteBranch[] = [];
  for (const line of await lines(["for-each-ref", "refs/remotes", "--format=%(refname:lstrip=2)%00%(symref)"])) {
    const [ref, symref] = line.split("\0");
    const slash = ref.indexOf("/");
    if (symref || slash < 0) continue;
    const name = ref.slice(slash + 1);
    if (!localSet.has(name)) remote.push({ ref, remote: ref.slice(0, slash), name });
  }
  return { local, remote };
}

export async function listBranches(cwd: string): Promise<BranchesResponse> {
  const raw = (await runGit(["branch", "-a", "--format=%(refname:short)"], { cwd })).toString("utf-8");
  const branches = raw
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((b) => b.trim());
  const current = await currentBranch(cwd);
  const { local, remote } = await listLocalAndRemote(cwd);
  return { current, branches, local, remote };
}

/** A commit message prefix based on the changed files. */
export async function suggestMessage(cwd: string): Promise<string> {
  const status = (await runGit(["status", "--porcelain", "-uall"], { cwd })).toString("utf-8");
  const files = status
    .split("\n")
    .filter(Boolean)
    .map((l) => l.slice(3));

  // Detect projects from file paths (files are like "projects/my-project/notes/...")
  const projects = [
    ...new Set(
      files
        .filter((f) => f.startsWith("projects/"))
        .map((f) => f.split("/")[1])
        .filter(Boolean),
    ),
  ];

  // Detect types
  const types = [
    ...new Set(
      files.map((f) => {
        if (f.includes("/notes/")) return "note";
        if (f.includes("/progress/")) return "progress";
        if (f.includes("/plans/")) return "plan";
        if (f.includes("/memo/")) return "memo";
        return "update";
      }),
    ),
  ];

  const type = types.length === 1 ? types[0] : "update";
  const project =
    projects.length === 1
      ? projects[0]
      : projects.length > 0
        ? projects.join("+")
        : "workspace";

  return `${type}(${project}): `;
}
