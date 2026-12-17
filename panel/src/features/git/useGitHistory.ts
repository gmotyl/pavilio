import { useQuery } from "@tanstack/react-query";
import { statusMessage } from "../../lib/api/client";
import { gitQueries } from "../../lib/query/keys";

export interface Commit {
  sha: string;
  shortSha: string;
  message: string;
  author: string;
  date: string;
}

export interface CommitFile {
  status: string;
  path: string;
}

export type GitLog =
  | { status: "loading" }
  | { status: "error"; error: string }
  | { status: "ready"; commits: Commit[] };

/**
 * The latest commits of a repo (workspace repo when undefined), from the cached
 * `gitQueries.log` read; `reload()` asks again (e.g. a Retry after a failure). Cached commits
 * stay shown while a refetch runs; a failed read with nothing cached is an error, and a retry
 * of it reads as loading until it answers.
 */
export function useGitLog(repo?: string, limit = 30): GitLog & { reload: () => void } {
  const { data, error, isFetching, refetch } = useQuery(gitQueries.log(repo, limit));
  const reload = () => void refetch();
  if (data) return { status: "ready", commits: data, reload };
  if (error && !isFetching) return { status: "error", error: statusMessage(error), reload };
  return { status: "loading", reload };
}

const NONE: CommitFile[] = [];

/**
 * Files one commit touched; empty (and loading) until the answer for this sha arrives. Cached
 * per sha and never re-read, not even on `git-change` (a commit never changes; see
 * `gitQueries.commitFiles`); `reload()` re-asks after a failure.
 */
export function useCommitFiles(repo: string | undefined, sha: string | null) {
  const { data, error, refetch } = useQuery({ ...gitQueries.commitFiles(repo, sha ?? ""), enabled: !!sha });
  return {
    files: (sha && data) || NONE,
    error: sha && error ? statusMessage(error) : undefined,
    loading: !!sha && data === undefined && !error,
    reload: () => void refetch(),
  };
}
