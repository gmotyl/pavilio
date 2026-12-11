import type {
  BranchesResponse,
  BranchResponse,
  ChangedResponse,
  CheckoutRequest,
  CheckoutResponse,
  CloneRequest,
  CloneResponse,
  CommitFilesResponse,
  CommitRequest,
  CommitResponse,
  DiffRefResponse,
  DiffResponse,
  FetchRequest,
  FetchResponse,
  FileResponse,
  GrepResponse,
  LogResponse,
  PushRequest,
  PushResponse,
  ResolveResponse,
  StageRequest,
  StageResponse,
  StatusResponse,
  SuggestMessageResponse,
  TreeResponse,
  WorktreesResponse,
} from "../../../shared/api/git";
import { apiGet, apiGetText, apiPost } from "./client";

/**
 * Typed client for the `/api/git` route family. Each function sends exactly
 * the request its call sites built by hand: same parameter order and
 * encoding, and no `fetch` init unless the call site passed one.
 */

const BASE = "/api/git";

/** `?a=1&b=2` from the defined entries, in the order given; `""` when none are. */
function query(params: [string, string | number | undefined][]): string {
  const parts = params.filter(([, v]) => v !== undefined).map(([k, v]) => `${k}=${encodeURIComponent(v as string | number)}`);
  return parts.length ? `?${parts.join("&")}` : "";
}

/** An empty `repo` targets the workspace repo, like an absent one. */
const repoParam = (repo: string | undefined): [string, string | undefined] => ["repo", repo || undefined];

export const gitApi = {
  status: (repo?: string) => apiGet<StatusResponse>(`${BASE}/status${query([repoParam(repo)])}`),
  branch: (repo?: string) => apiGet<BranchResponse>(`${BASE}/branch${query([repoParam(repo)])}`),
  suggestMessage: (repo?: string) => apiGet<SuggestMessageResponse>(`${BASE}/suggest-message${query([repoParam(repo)])}`),
  branches: (repo?: string) => apiGet<BranchesResponse>(`${BASE}/branches${query([repoParam(repo)])}`),
  worktrees: (repo: string) => apiGet<WorktreesResponse>(`${BASE}/worktrees${query([["repo", repo]])}`),
  log: (limit: number, repo?: string) => apiGet<LogResponse>(`${BASE}/log${query([["limit", limit], repoParam(repo)])}`),
  commitFiles: (sha: string, repo?: string) => apiGet<CommitFilesResponse>(`${BASE}/commit-files${query([["sha", sha], repoParam(repo)])}`),
  resolve: (repo: string, ref: string) => apiGet<ResolveResponse>(`${BASE}/resolve${query([["repo", repo], ["ref", ref]])}`),
  tree: (repo: string, ref?: string) => apiGet<TreeResponse>(`${BASE}/tree${query([["repo", repo], ["ref", ref]])}`),
  changed: (repo: string, base: string, head: string) =>
    apiGet<ChangedResponse>(`${BASE}/changed${query([["repo", repo], ["base", base], ["head", head]])}`),
  /** Working-tree diff of `file`, or its diff in commit `sha`; `against: "HEAD"` counts staged edits too. */
  diff: ({ file, repo, sha, against }: { file: string; repo?: string; sha?: string; against?: "HEAD" }) =>
    apiGet<DiffResponse>(`${BASE}/diff${query([["sha", sha], ["file", file], repoParam(repo), ["against", against]])}`),
  /** Unified diff of `path` between two refs, as text. */
  diffRef: (repo: string, base: string, head: string, path: string) =>
    apiGetText(`${BASE}/diff-ref${query([["repo", repo], ["base", base], ["head", head], ["path", path]])}`) as Promise<DiffRefResponse>,
  /** A file's text, from the working tree or at `ref` (413 too large, 415 binary). */
  file: (path: string, { repo, ref }: { repo?: string; ref?: string } = {}) =>
    apiGetText(`${BASE}/file${query([repoParam(repo), ["ref", ref], ["path", path]])}`) as Promise<FileResponse>,
  /** Text search in one checkout; `files` narrows it to those paths. Always sends an init, as its call site did. */
  grep: (repo: string, q: string, { files, signal }: { files?: string[]; signal?: AbortSignal } = {}) =>
    apiGet<GrepResponse>(`${BASE}/grep${query([["q", q], ["repo", repo], ["files", files?.join(",")]])}`, { signal }),

  stage: (body: StageRequest) => apiPost<StageResponse>(`${BASE}/stage`, body),
  commit: (body: CommitRequest) => apiPost<CommitResponse>(`${BASE}/commit`, body),
  push: (body: PushRequest) => apiPost<PushResponse>(`${BASE}/push`, body),
  fetch: (body: FetchRequest) => apiPost<FetchResponse>(`${BASE}/fetch`, body),
  clone: (body: CloneRequest) => apiPost<CloneResponse>(`${BASE}/clone`, body),
  checkout: (body: CheckoutRequest) => apiPost<CheckoutResponse>(`${BASE}/checkout`, body),
};
