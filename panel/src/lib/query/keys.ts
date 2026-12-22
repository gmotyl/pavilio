import { queryOptions } from "@tanstack/react-query";
import type { PrState, PullRequest, ReviewComment, Unavailable } from "../../../server/lib/prs/provider";
import type { TimeEntry } from "../../../server/lib/time-store";
import { ApiError, ShapeError, apiGet, apiPost, bodyError, isClientError } from "../api/client";
import { gitApi } from "../api/git";
import { projectsApi } from "../api/projects";
import type {
  BranchesResponse,
  ChangedResponse,
  CommitFile,
  DiffResponse,
  GrepResult,
  LogCommit,
  StatusEntry,
  TreeEntry,
  Worktree,
} from "../../../shared/api/git";
import { encodePathSegments } from "../../../shared/api/path-segments";

/**
 * The query key factory: the one module that names every cached read's key and fetch function.
 * A key's first segment is its domain (`projects`, `files`, `scripts`, …), so the realtime bridge
 * and write call sites can invalidate a whole domain, or one project, by prefix.
 *
 * Every `queryFn` sends the request its hook sent before the cache: through the family client
 * where one exists, else `apiGet` with the URL built here. The query `signal` is
 * passed through wherever the call accepts one.
 */

/**
 * Push-fresh: the read never goes stale on its own; it is refreshed only when the realtime channel
 * reports a change to its data (or a write invalidates it).
 */
export const PUSH_FRESH = { staleTime: Infinity } as const;

/**
 * The tab-wide terminal session list. Its owner (`features/terminal/sessionStore`) refetches it
 * itself on the `terminal-sessions` and `realtime-reconnect` frames, so the realtime bridge must
 * leave it out of the invalidate-everything it runs on the synthetic `file-change` (`path: ""`)
 * published right after `realtime-reconnect`: otherwise one reconnect would cancel and restart
 * the store's GET, costing two requests. Named here, not in the feature, because `lib/query` never imports a
 * feature.
 */
export const TERMINAL_SESSIONS_KEY = ["terminal-sessions"] as const;

/**
 * Pinned to commit SHAs: the answer can never change, so the read is never stale. `"static"`, not
 * `Infinity`, so an invalidation (a `git-change`, a reconnect, a git write's repo prefix) never
 * refetches it either. A read at a ref (a branch, `HEAD`) or of the working tree must never carry
 * this.
 */
const SHA_PINNED = { staleTime: "static" } as const;

/**
 * How long a read that lists or holds a linked repository's files stays fresh (the client default).
 * The watcher covers only the projects root, so no `file-change` ever names a file in a linked repo:
 * push-fresh, such a read would never refresh. Timed, a revisit after 30 s re-reads it, as every
 * visit did before the cache.
 */
export const LINKED_REPO_FRESH_MS = 30_000;

/**
 * Whether a listed source is a linked repository's rather than the project's own: the server names
 * them `repo:<name>` (Context tab) and `openspec:repo:<name>[@<worktree>]` (Plans tab).
 */
export function isLinkedRepoSource(id: string): boolean {
  return id.startsWith("repo:") || id.startsWith("openspec:repo:");
}

/**
 * A listing's staleTime: push-fresh while every source it reads is the project's own, timed once
 * one is a linked repo (judged on the last answer; none yet means push-fresh). The plans tree
 * omits a linked repo's OpenSpec source while it holds no change, so its `readsLinkedRepos` flag
 * counts too: else the repo's first change would never be read.
 */
function freshUnlessLinked(
  listing: { sources: { id: string }[]; readsLinkedRepos?: boolean } | undefined,
): number {
  const linked = listing?.readsLinkedRepos || listing?.sources.some((s) => isLinkedRepoSource(s.id));
  return linked ? LINKED_REPO_FRESH_MS : Infinity;
}

/** A file read's staleTime: push-fresh under the watched projects root, timed in a linked repo. */
function fileFreshness(linked: boolean) {
  return { staleTime: linked ? LINKED_REPO_FRESH_MS : Infinity };
}

/** Timed read for pull requests: stale after 15 s (the window `usePrs` kept fresh before the cache). */
const PR_FRESH_MS = 15_000;

/**
 * How long a failed file-list load waits before the next try, by failure count: 2 s, 5 s, 10 s,
 * then every 30 s until one succeeds.
 */
const FILE_LIST_RETRY_DELAYS_MS = [2_000, 5_000, 10_000, 30_000];

/**
 * Retry policy of the file index and the listings: keep retrying (the server may still be
 * building its index at startup) on a bounded backoff, except on a 4xx. Set on the query options
 * rather than in a hook, so every observer of the key runs the same policy.
 */
const FILE_LIST_RETRY = {
  retry: (_failureCount: number, error: unknown) => !isClientError(error),
  // TanStack counts failures from 0 when it asks for the delay before the next try.
  retryDelay: (failureCount: number) =>
    FILE_LIST_RETRY_DELAYS_MS[Math.min(failureCount, FILE_LIST_RETRY_DELAYS_MS.length - 1)],
};

/** One entry of `GET /api/files/index`, as the server sends it. */
export interface FileIndexEntry {
  relativePath: string;
  project?: string;
  modified: number;
  archived?: boolean;
}

/** `GET /api/files/read/<path>`, as the server sends it. */
export interface FileRead {
  path: string;
  absolutePath: string;
  /** Empty for a `meta=1` read, and for a `maxBytes` read of a larger file. */
  content: string;
  tooLarge?: true;
}

export const projectsQueries = {
  list: () =>
    queryOptions({
      queryKey: ["projects", "list"] as const,
      queryFn: () => projectsApi.list(),
      ...PUSH_FRESH,
    }),
  detail: (p: string) =>
    queryOptions({
      queryKey: ["projects", p, "detail"] as const,
      queryFn: () => projectsApi.detail(p),
      ...PUSH_FRESH,
    }),
  plans: (p: string) =>
    queryOptions({
      queryKey: ["projects", p, "plans"] as const,
      queryFn: () => projectsApi.plansTree(p),
      staleTime: (query) => freshUnlessLinked(query.state.data),
    }),
  context: (p: string) =>
    queryOptions({
      queryKey: ["projects", p, "context"] as const,
      queryFn: () => projectsApi.context(p),
      staleTime: (query) => freshUnlessLinked(query.state.data),
    }),
  wiki: (p: string) =>
    queryOptions({
      queryKey: ["projects", p, "wiki"] as const,
      queryFn: () => projectsApi.wiki(p),
      ...PUSH_FRESH,
    }),
  /**
   * One file the Plans tab opens, by the absolute path the plans tree lists (it may lie in a
   * linked repo outside the projects root). Its own key segment, not one under `plans`, so the
   * tree and the open file are invalidated apart; the realtime bridge matches a `file-change`
   * on the whole absolute path. `linked`: the file lies in a linked repo, where no `file-change`
   * reaches, so the read is timed instead of push-fresh (the key is the same either way).
   */
  planFile: (p: string, absolutePath: string, linked = false) =>
    queryOptions({
      queryKey: ["projects", p, "planFile", absolutePath] as const,
      queryFn: ({ signal }) => projectsApi.planFile(p, absolutePath, { signal }),
      ...fileFreshness(linked),
    }),
  /** One file the Context tab opens, by absolute path; cached, invalidated and timed as `planFile` is. */
  contextFile: (p: string, absolutePath: string, linked = false) =>
    queryOptions({
      queryKey: ["projects", p, "contextFile", absolutePath] as const,
      queryFn: ({ signal }) => projectsApi.contextFile(p, absolutePath, { signal }),
      ...fileFreshness(linked),
    }),
  mockupsToday: (p: string) =>
    queryOptions({
      queryKey: ["projects", p, "mockupsToday"] as const,
      queryFn: ({ signal }) => projectsApi.mockupsToday(p, { signal }),
      ...PUSH_FRESH,
    }),
};

export const filesQueries = {
  /** The projects root's file index. */
  index: () =>
    queryOptions({
      queryKey: ["files", "index"] as const,
      queryFn: ({ signal }) => apiGet<FileIndexEntry[]>("/api/files/index", { signal }),
      ...PUSH_FRESH,
      ...FILE_LIST_RETRY,
    }),
  /**
   * The file listing of a root other than projects (skills, command dirs), same entry shape as
   * the index. The watcher covers only the projects root, so no push names a listing's files;
   * the realtime bridge refreshes every listing on any `file-change` instead, and the read also
   * goes stale after the default 30 s, so a remount refetches an edit no file-change followed.
   */
  listing: (root: string) =>
    queryOptions({
      queryKey: ["files", "listing", root] as const,
      queryFn: ({ signal }) => apiGet<FileIndexEntry[]>(`/api/files/listing?root=${root}`, { signal }),
      ...FILE_LIST_RETRY,
    }),
  /**
   * A file's contents and absolute path; `path` is raw, relative to the projects root. The key
   * keeps it raw, as the realtime bridge matches it; the URL encodes each segment, so a `#`, `?`
   * or `%` in a name stays in the path. `query` is a read variant's query string (`meta=1`,
   * `maxBytes=N`): it answers differently, so it is cached under its own key, one segment below
   * the plain read's, where the bridge's file-change match on the path still reaches it.
   */
  read: (path: string, query = "") =>
    queryOptions({
      queryKey: ["files", "read", path, ...(query ? [query] : [])] as const,
      queryFn: ({ signal }) =>
        apiGet<FileRead>(`/api/files/read/${encodePathSegments(path)}${query ? `?${query}` : ""}`, { signal }),
      ...PUSH_FRESH,
    }),
};

export const scriptsQueries = {
  /**
   * The workspace scripts; the body is left for the hook to validate, as it did before.
   * A timed read (the client default 30 s staleTime), not push-fresh: `scripts/scripts.json` lies
   * at the workspace root, outside the watched projects root, so no frame ever invalidates this
   * key. The hook re-read it on every ProjectView mount before the cache; going stale after 30 s
   * lets a remount pick up an edit without refetching on every tab switch.
   */
  list: () =>
    queryOptions({
      queryKey: ["scripts"] as const,
      queryFn: ({ signal }) => apiGet<unknown>("/api/scripts", { signal }),
    }),
};

/** `GET /api/prs/one`: one PR with its state, as the server sends it. */
export type OnePr = PullRequest & { state: PrState };

/** A linked repo whose PRs could not be listed, and why. */
export interface UnavailableRepo {
  repo: string;
  reason: Unavailable;
  /** The origin host, when the server knows it (`unknown-forge`, `glab-*`). */
  host?: string;
}

/** `GET /api/prs`: a project's open PRs across its linked repos. */
export interface PrsResponse {
  prs: PullRequest[];
  unavailable: UnavailableRepo[];
}

/** `POST /api/prs/open`: the SHAs the PR's refs were fetched at, and its description. */
export interface OpenedPr {
  head: string;
  base: string;
  body?: string;
}

/**
 * Pull requests, keyed under their project: `["prs", p]` reaches every PR read of a project.
 * The list is a timed read (`PR_FRESH_MS`): no push names a PR change. A single PR's reads carry
 * its repo's checkout path as well as its number: two linked repos can both have a #n.
 */
export const prsQueries = {
  /** The project's open PRs; the server caches the forge's answer for a minute anyway. */
  list: (p: string) =>
    queryOptions({
      queryKey: ["prs", p] as const,
      queryFn: ({ signal }) => apiGet<PrsResponse>(`/api/prs?project=${encodeURIComponent(p)}`, { signal }),
      staleTime: PR_FRESH_MS,
    }),
  /**
   * Review's opening of a PR: the server fetches its refs into the clone and answers the SHAs it
   * resolved, so every read of the review is pinned to them. A read in practice (D7), held as a
   * timed query (the client default 30 s); a Re-open refetches it. Not retried: each attempt runs
   * a `git fetch`, and a 502 (no forge CLI, not logged in) does not heal by asking again.
   */
  open: (p: string, repoPath: string, n: number) =>
    queryOptions({
      queryKey: ["prs", p, "open", repoPath, n] as const,
      queryFn: ({ signal }) => apiPost<OpenedPr>("/api/prs/open", { repo: repoPath, number: n }, { signal }),
      retry: false,
    }),
  /** A PR's review comments, from the forge; a timed read, not retried (a forge call). */
  comments: (p: string, repoPath: string, n: number) =>
    queryOptions({
      queryKey: ["prs", p, "comments", repoPath, n] as const,
      queryFn: ({ signal }) =>
        apiGet<ReviewComment[]>(`/api/prs/comments?repo=${encodeURIComponent(repoPath)}&number=${n}`, { signal }),
      retry: false,
    }),
  /**
   * One PR of a linked repo. The repo is in the key (two linked repos can both have a #n).
   * `takeFresh`, when given, is asked once per fetch whether this one should bypass the server's
   * PR cache (`fresh=1`): a hook sets its flag and refetches, and the answer lands under the same
   * key. Not retried: a 502 names a missing or unauthenticated forge CLI, which asking again
   * does not fix, and a 404 names an unlinked repo or a gone project.
   */
  one: (p: string, repo: string, n: number, { takeFresh }: { takeFresh?: () => boolean } = {}) =>
    queryOptions({
      queryKey: ["prs", p, "one", repo, n] as const,
      queryFn: ({ signal }) => {
        const qs = new URLSearchParams({ project: p, repo, number: String(n) });
        if (takeFresh?.()) qs.set("fresh", "1");
        return apiGet<OnePr>(`/api/prs/one?${qs}`, { signal });
      },
      staleTime: PR_FRESH_MS,
      retry: false,
    }),
};

/**
 * A git read's repo segment: the checkout's absolute path, which names one repo however many
 * projects link a repo of the same name; `""` is the workspace repo (what an absent `repo` reads).
 */
const repoSegment = (repo: string | undefined) => repo || "";

/** Every git read of one checkout, the prefix a git write invalidates. */
export const gitRepoKey = (repo: string | undefined) => ["git", repoSegment(repo)] as const;

/**
 * `GET /api/git/file`: the text, or the status the server refused it with. A refusal is an answer
 * (413 too large, 415 binary, 404 not at that ref), not a failure, so it is cached and never
 * retried; the viewer decides what to show for it.
 */
export type GitFileRead = { content: string } | { refused: 404 | 413 | 415; body: unknown };

const REFUSALS = new Set([404, 413, 415]);

async function readGitFile(path: string, repo: string, ref?: string): Promise<GitFileRead> {
  try {
    return { content: await gitApi.file(path, { repo, ref }) };
  } catch (e) {
    if (e instanceof ApiError && REFUSALS.has(e.status)) return { refused: e.status as 404 | 413 | 415, body: e.body };
    throw e;
  }
}

/**
 * An answer of an unexpected shape fails the read, so the cache keeps the last good one; the
 * client's default retry declines a `ShapeError`.
 */
function shaped<T>(ok: boolean, value: T, what: string): T {
  if (!ok) throw new ShapeError(`Unexpected ${what} answer`);
  return value;
}

/**
 * Git reads of one checkout, keyed `["git", repo, …]` (see `gitRepoKey`). Timed reads (the client
 * default 30 s): `git-change` is broadcast only by the panel's own git routes, so a commit made in
 * a terminal reaches the cache only when a read goes stale. A read pinned to a commit SHA never
 * changes, so it is never stale and no invalidation refetches it (`SHA_PINNED`); the `resolve`
 * that turns a ref into a SHA is timed. The status, branch and suggestion reads are shape-checked:
 * the Code view mounts them with every checkout, so an odd answer must fail the read, not the view.
 */
export const gitQueries = {
  status: (repo?: string) =>
    queryOptions({
      queryKey: [...gitRepoKey(repo), "status"] as const,
      queryFn: async (): Promise<StatusEntry[]> => {
        const status: unknown = await gitApi.status(repo);
        return shaped(Array.isArray(status), status as StatusEntry[], "git status");
      },
    }),
  /** The checked-out branch's name (`HEAD` when detached). */
  branch: (repo?: string) =>
    queryOptions({
      queryKey: [...gitRepoKey(repo), "branch"] as const,
      queryFn: async (): Promise<string> => {
        const head: { branch?: unknown } | null = await gitApi.branch(repo);
        return shaped(typeof head?.branch === "string", head?.branch as string, "git branch");
      },
    }),
  /** The commit message the server suggests for the working-tree changes (a cheap heuristic). */
  suggestMessage: (repo?: string) =>
    queryOptions({
      queryKey: [...gitRepoKey(repo), "suggestMessage"] as const,
      queryFn: async (): Promise<string> => {
        const suggest: { suggestion?: unknown } | null = await gitApi.suggestMessage(repo);
        return shaped(typeof suggest?.suggestion === "string", suggest?.suggestion as string, "commit suggestion");
      },
    }),
  /** Local and remote branches; the body is left for each hook to read, as each did before. */
  branches: (repo?: string) =>
    queryOptions({
      queryKey: [...gitRepoKey(repo), "branches"] as const,
      queryFn: (): Promise<BranchesResponse | null> => gitApi.branches(repo),
    }),
  log: (repo: string | undefined, limit: number) =>
    queryOptions({
      queryKey: [...gitRepoKey(repo), "log", limit] as const,
      queryFn: (): Promise<LogCommit[]> => gitApi.log(limit, repo),
    }),
  /** Files one commit touched: pinned to its SHA, so never re-read. */
  commitFiles: (repo: string | undefined, sha: string) =>
    queryOptions({
      queryKey: [...gitRepoKey(repo), "commitFiles", sha] as const,
      queryFn: (): Promise<CommitFile[]> => gitApi.commitFiles(sha, repo),
      ...SHA_PINNED,
    }),
  /** The SHA a ref points at now: a timed read, the step every read at a SHA waits for. */
  resolve: (repo: string, ref: string) =>
    queryOptions({
      queryKey: [...gitRepoKey(repo), "resolve", ref] as const,
      queryFn: async (): Promise<string> => {
        const data: { sha?: unknown } | null = await gitApi.resolve(repo, ref);
        return shaped(typeof data?.sha === "string", data?.sha as string, "git resolve");
      },
    }),
  /** The working tree's files with their uncommitted status. */
  workTree: (repo: string) =>
    queryOptions({
      queryKey: [...gitRepoKey(repo), "workTree"] as const,
      queryFn: async (): Promise<TreeEntry[]> => (await gitApi.tree(repo))?.files ?? [],
    }),
  /** The files at a commit SHA. */
  tree: (repo: string, sha: string) =>
    queryOptions({
      queryKey: [...gitRepoKey(repo), "tree", sha] as const,
      queryFn: async (): Promise<TreeEntry[]> => (await gitApi.tree(repo, sha))?.files ?? [],
      ...SHA_PINNED,
    }),
  /** Files changed between two commit SHAs (`base...head`). */
  changed: (repo: string, base: string, head: string) =>
    queryOptions({
      queryKey: [...gitRepoKey(repo), "changed", base, head] as const,
      queryFn: async (): Promise<ChangedResponse> => (await gitApi.changed(repo, base, head)) ?? [],
      ...SHA_PINNED,
    }),
  /** One file's uncommitted diff, against HEAD so staged edits count too. */
  workDiff: (repo: string, path: string) =>
    queryOptions({
      queryKey: [...gitRepoKey(repo), "workDiff", path] as const,
      queryFn: (): Promise<DiffResponse | null> => gitApi.diff({ file: path, repo, against: "HEAD" }),
    }),
  /** One file's diff in commit `sha`. */
  diff: (repo: string, sha: string, path: string) =>
    queryOptions({
      queryKey: [...gitRepoKey(repo), "diff", sha, path] as const,
      queryFn: (): Promise<DiffResponse | null> => gitApi.diff({ sha, file: path, repo }),
      ...SHA_PINNED,
    }),
  /** One file's diff between two commit SHAs, as text. */
  diffRef: (repo: string, base: string, head: string, path: string) =>
    queryOptions({
      queryKey: [...gitRepoKey(repo), "diffRef", base, head, path] as const,
      queryFn: (): Promise<string> => gitApi.diffRef(repo, base, head, path),
      ...SHA_PINNED,
    }),
  /** One file of the working tree. */
  workFile: (repo: string, path: string) =>
    queryOptions({
      queryKey: [...gitRepoKey(repo), "workFile", path] as const,
      queryFn: () => readGitFile(path, repo),
    }),
  /** One file at a commit SHA. */
  file: (repo: string, sha: string, path: string) =>
    queryOptions({
      queryKey: [...gitRepoKey(repo), "file", sha, path] as const,
      queryFn: () => readGitFile(path, repo, sha),
      ...SHA_PINNED,
    }),
  /**
   * `git grep` of the working tree for `q`, each result tagged with the repo it came from. A timed
   * read: repeating a search within 30 s asks nothing. A failure (e.g. a pattern git refuses,
   * answered as a 500) fails the read at once, never retried: asking again gets the same refusal.
   * The caller decides what to show for it.
   */
  grep: (repo: string, q: string) =>
    queryOptions({
      queryKey: [...gitRepoKey(repo), "grep", q] as const,
      queryFn: async ({ signal }): Promise<GrepResult[]> => {
        const results: unknown = await gitApi.grep(repo, q, { signal });
        return Array.isArray(results) ? (results as GrepResult[]).map((r) => ({ ...r, project: repo })) : [];
      },
      retry: false,
    }),
  /**
   * A repo's checkouts, main first. Never fails: a failed or empty listing reads as the main
   * checkout alone, so the switcher always has a row to offer.
   */
  worktrees: (path: string) =>
    queryOptions({
      queryKey: [...gitRepoKey(path), "worktrees"] as const,
      queryFn: async (): Promise<Worktree[]> => {
        const fallback = [{ path, head: "", branch: null }];
        try {
          const list: Worktree[] | null = await gitApi.worktrees(path);
          return Array.isArray(list) && list.length ? list : fallback;
        } catch {
          return fallback;
        }
      },
    }),
  /**
   * `git fetch` of every remote of a checkout, held as a query only for its run state: its time
   * (`dataUpdatedAt`), whether it runs, and its failure, per checkout and for the page's lifetime
   * (`gcTime: Infinity`, one entry per checkout), so a remount still knows when it last ran.
   * Observers keep it disabled: it never runs on mount, on staleness or on an invalidation, only
   * through `fetchQuery`. Not retried: a fetch is a network write to the remotes' refs.
   */
  remoteFetch: (repo: string) =>
    queryOptions({
      queryKey: [...gitRepoKey(repo), "remoteFetch"] as const,
      queryFn: () =>
        gitApi.fetch({ repo }).catch((e: unknown) => {
          // The server's `error`, or a generic line when it sent none.
          throw e instanceof ApiError ? new Error(bodyError(e.body) || "Fetch failed") : e;
        }),
      gcTime: Infinity,
      retry: false,
    }),
};

/** One place `GET /api/code/definition` names for a symbol. */
export interface DefinitionLocation {
  path: string;
  line: number;
  col: number;
}

/**
 * Code-navigation lookups, keyed `["code", …]`. Timed reads (the client default 30 s): the
 * answer follows the working tree, which no push reports, so it is trusted only that long.
 */
export const codeQueries = {
  /**
   * Where the symbol at `line`:`col` of `path` (relative to `root`) is defined. Not retried: a
   * failed lookup shows its notice at once, and the next click asks again.
   */
  definition: (root: string, path: string, line: number, col: number) =>
    queryOptions({
      queryKey: ["code", "definition", root, path, line, col] as const,
      queryFn: async ({ signal }): Promise<DefinitionLocation[]> => {
        const q = encodeURIComponent;
        const url = `/api/code/definition?repo=${q(root)}&path=${q(path)}&line=${line}&col=${col}`;
        const body = await apiGet<{ locations?: DefinitionLocation[] } | null>(url, { signal });
        return body?.locations ?? [];
      },
      retry: false,
    }),
};

/** `GET /api/time/today`: one project's entries dated today (local time) and their totals. */
export interface TimeToday {
  entries?: TimeEntry[];
  totals?: { busyMinutes: number; manualMinutes: number };
}

/** One manual entry of `GET /api/time/range`, as the report lists it. */
export interface TimeRangeEntry {
  date: string;
  minutes: number;
  note?: string;
}

/**
 * Time-tracking reads, keyed under their project: `["time", p]` reaches every time read of a
 * project, the prefix a time write (append, patch, delete) invalidates. Both endpoints answer for
 * one project only. Timed reads (the client default 30 s), not push-fresh: the realtime bridge
 * maps no `time/` file change to them, so an entry another machine synced in shows once the read
 * goes stale; this panel's own writes invalidate at once.
 */
export const timeQueries = {
  today: (p: string) =>
    queryOptions({
      queryKey: ["time", p, "today"] as const,
      queryFn: ({ signal }) => apiGet<TimeToday>(`/api/time/today?project=${encodeURIComponent(p)}`, { signal }),
    }),
  /** Manual entries dated `from`..`to` inclusive (`YYYY-MM-DD`). */
  range: (p: string, from: string, to: string) =>
    queryOptions({
      queryKey: ["time", p, "range", from, to] as const,
      queryFn: ({ signal }) =>
        apiGet<{ entries?: TimeRangeEntry[] }>(
          `/api/time/range?project=${encodeURIComponent(p)}&from=${from}&to=${to}`,
          { signal },
        ),
    }),
};

/** Every time read of one project, the prefix a time write invalidates. */
export const timeProjectKey = (p: string) => ["time", p] as const;
