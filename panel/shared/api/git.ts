import { z } from "zod";

/**
 * API contract for the `/api/git` route family (`server/routes/git.ts`).
 *
 * Request schemas carry the checks the handlers used to write by hand, with
 * the same messages: the server answers `400 { error: <first issue> }`, so the
 * first failing check (in shape order) is the message a client sees.
 * Responses are plain interfaces; the browser never runs these schemas.
 */

const noNul = (s: string) => !s.includes("\0");

/** A repo path; absent (or empty) targets the workspace repo. */
const Repo = z.string({ error: "repo must be a string" }).optional();

// --- Request bodies ---

const STAGE_FILES = "files array required";
export const StageRequest = z.object(
  {
    files: z.array(z.string({ error: STAGE_FILES }).min(1, STAGE_FILES).refine(noNul, STAGE_FILES), {
      error: STAGE_FILES,
    }),
    repo: Repo,
  },
  { error: STAGE_FILES },
);
export type StageRequest = z.infer<typeof StageRequest>;

const COMMIT_MESSAGE = "message required";
export const CommitRequest = z.object(
  {
    message: z.string({ error: COMMIT_MESSAGE }).min(1, COMMIT_MESSAGE).refine(noNul, COMMIT_MESSAGE),
    repo: Repo,
  },
  { error: COMMIT_MESSAGE },
);
export type CommitRequest = z.infer<typeof CommitRequest>;

/** No body at all is fine: it pushes the workspace repo. */
export const PushRequest = z.object({ repo: Repo }, { error: "request body must be an object" }).optional();
export type PushRequest = z.infer<typeof PushRequest>;

/** No body at all is fine: it fetches the workspace repo. */
export const FetchRequest = z.object({ repo: Repo }, { error: "request body must be an object" }).optional();
export type FetchRequest = z.infer<typeof FetchRequest>;

const CLONE_FIELDS = "project, repo and path required";
const cloneField = () => z.string({ error: CLONE_FIELDS }).min(1, CLONE_FIELDS);
/** One repos.json entry of `project`, named `repo` (its name, not a path) at `path`. */
export const CloneRequest = z.object(
  { project: cloneField(), repo: cloneField(), path: cloneField() },
  { error: CLONE_FIELDS },
);
export type CloneRequest = z.infer<typeof CloneRequest>;

const CHECKOUT_BRANCH = "branch parameter required";
export const CheckoutRequest = z.object(
  {
    branch: z
      .string({ error: CHECKOUT_BRANCH })
      .min(1, CHECKOUT_BRANCH)
      // A leading `-` would be parsed as an option (e.g. --orphan).
      .refine((b) => !b.startsWith("-") && noNul(b), { error: (iss) => `invalid branch: ${String(iss.input)}` }),
    repo: Repo,
    /** Check `branch` (a remote ref) out as a local tracking branch. Any non-boolean is ignored. */
    track: z.boolean().optional().catch(undefined),
  },
  { error: CHECKOUT_BRANCH },
);
export type CheckoutRequest = z.infer<typeof CheckoutRequest>;

// --- Responses ---

/** Every error answer: `code`/`path` for repo-missing and clone conflicts, the rest for file reads. */
export interface GitErrorResponse {
  error: string;
  code?: string;
  path?: string;
  tooLarge?: true;
  size?: number;
  binary?: true;
}

/** GET /resolve */
export interface ResolveResponse {
  sha: string;
}

/** Working-tree status of a tree entry; `null` when unchanged (and always at a ref). */
export type TreeStatus = "M" | "A" | "D" | "R" | "?" | null;

export interface TreeEntry {
  path: string;
  status: TreeStatus;
  add?: number;
  del?: number;
}

/** GET /tree */
export interface TreeResponse {
  files: TreeEntry[];
}

/** GET /file: the file's text (413 too large, 415 binary). */
export type FileResponse = string;

/** GET /diff-ref: a unified diff. */
export type DiffRefResponse = string;

export interface ChangedFile {
  path: string;
  status: "M" | "A" | "D" | "R";
  add: number;
  del: number;
}

/** GET /changed */
export type ChangedResponse = ChangedFile[];

export interface StatusEntry {
  /** Porcelain XY, trimmed (`M`, `??`, `R`, …). */
  status: string;
  path: string;
  /** Rename/copy source. */
  from?: string;
}

/** GET /status */
export type StatusResponse = StatusEntry[];

/** GET /diff */
export interface DiffResponse {
  diff: string;
  tooLarge?: true;
  size?: number;
  binary?: true;
}

export interface LogCommit {
  sha: string;
  shortSha: string;
  message: string;
  author: string;
  date: string;
}

/** GET /log */
export type LogResponse = LogCommit[];

export interface CommitFile {
  status: string;
  path: string;
}

/** GET /commit-files */
export type CommitFilesResponse = CommitFile[];

/** POST /stage */
export interface StageResponse {
  ok: true;
  staged: number;
}

/** POST /commit */
export interface CommitResponse {
  ok: true;
}

/** POST /push */
export interface PushResponse {
  ok: true;
}

/** POST /fetch */
export interface FetchResponse {
  ok: true;
  fetchedAt: number;
}

/** POST /clone */
export interface CloneResponse {
  ok: true;
  path: string;
}

/** GET /branch: the checked-out branch, or `HEAD` when detached. */
export interface BranchResponse {
  branch: string;
}

export interface GrepMatch {
  line: number;
  text: string;
}

export interface GrepResult {
  relativePath: string;
  project: string;
  matches: GrepMatch[];
}

/** GET /grep */
export type GrepResponse = GrepResult[];

/** POST /checkout */
export interface CheckoutResponse {
  ok: true;
  branch: string;
  output: string;
}

export interface Worktree {
  path: string;
  head: string;
  branch: string | null;
}

/** GET /worktrees */
export type WorktreesResponse = Worktree[];

/** A remote-tracking branch: `ref` = `origin/feat/b`, `remote` = `origin`, `name` = `feat/b`. */
export interface RemoteBranch {
  ref: string;
  remote: string;
  name: string;
}

/** GET /branches */
export interface BranchesResponse {
  current: string;
  branches: string[];
  local: string[];
  /** Remote branches without a local twin. */
  remote: RemoteBranch[];
}

/** GET /suggest-message */
export interface SuggestMessageResponse {
  suggestion: string;
}
