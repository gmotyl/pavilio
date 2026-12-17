import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { ApiError, bodyError } from "../../lib/api/client";
import { gitApi } from "../../lib/api/git";
import { gitQueries, gitRepoKey } from "../../lib/query/keys";

export interface GitFile {
  status: string;
  path: string;
}

const NO_FILES: GitFile[] = [];
const NO_BRANCHES: string[] = [];

/** A git mutation that throws the server's `error` (or `fallback`) on a non-2xx answer. */
async function mutate(send: () => Promise<unknown>, fallback: string): Promise<void> {
  try {
    await send();
  } catch (e) {
    throw e instanceof ApiError ? new Error(bodyError(e.body) || fallback) : e;
  }
}

/**
 * Working-tree changes of one repo plus the stage / commit / push / checkout
 * actions on it. `repo` undefined targets the workspace repo. `branches: false`
 * skips the flat `gitApi.branches` list, for callers listing branches elsewhere.
 *
 * The reads live in the query cache (`gitQueries`), shared with every other view of the same
 * checkout; the realtime bridge refreshes them on `git-change`, and a write here invalidates this
 * repo's git reads (`gitRepoKey`) and no other's. A failed read keeps the last good answer.
 * `refetchOnMount: "always"` re-reads them on every mount even within the 30 s freshness, for
 * the /git page: an agent's edit emits only `file-change`, so a cached status could be stale.
 */
export function useGitChanges(
  repo?: string,
  { branches: listBranches = true, refetchOnMount }: { branches?: boolean; refetchOnMount?: "always" } = {},
) {
  const client = useQueryClient();
  const onMount = refetchOnMount ? { refetchOnMount } : {};
  const files = useQuery({ ...gitQueries.status(repo), ...onMount }).data ?? NO_FILES;
  const branch = useQuery({ ...gitQueries.branch(repo), ...onMount }).data ?? "";
  const suggestion = useQuery({ ...gitQueries.suggestMessage(repo), ...onMount }).data ?? "";
  const listed = useQuery({ ...gitQueries.branches(repo), ...onMount, enabled: listBranches }).data?.branches;
  const branches = listBranches && Array.isArray(listed) ? listed : NO_BRANCHES;
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [commitMsg, setCommitMsg] = useState("");
  const [loading, setLoading] = useState("");
  const [checkoutError, setCheckoutError] = useState("");
  const [actionError, setActionError] = useState("");
  // Stage, commit, push and checkout run one at a time: a checkout landing
  // mid commit-and-push would push whatever branch it switched to.
  const busy = useRef(false);
  const exclusive = async <T,>(label: string, run: () => Promise<T>, fallback: T): Promise<T> => {
    if (busy.current) return fallback;
    busy.current = true;
    setLoading(label);
    try {
      return await run();
    } finally {
      busy.current = false;
      setLoading("");
    }
  };

  /** Refetch this repo's git reads (status, branch, suggestion, branches, log, …); never rejects. */
  const refresh = () => client.invalidateQueries({ queryKey: gitRepoKey(repo) });

  /** `track` checks a remote branch out as a local tracking branch. */
  const checkout = (target: string, opts?: { track?: boolean }) =>
    target === branch
      ? Promise.resolve()
      : exclusive(
          "switching",
          async () => {
            setCheckoutError("");
            try {
              let data;
              try {
                data = await gitApi.checkout({
                  branch: target,
                  repo,
                  ...(opts?.track ? { track: true } : {}),
                });
              } catch (e) {
                // A refused checkout shows the server's `error` as is.
                if (!(e instanceof ApiError) || typeof e.body !== "object") throw e;
                setCheckoutError(bodyError(e.body) ?? "");
                return;
              }
              // The switch shows at once; the refresh below confirms it.
              client.setQueryData(gitQueries.branch(repo).queryKey, data.branch);
              // A stage/commit/push error belongs to the branch just left.
              setActionError("");
              await refresh();
            } catch (e: any) {
              setCheckoutError(e.message || "Checkout failed");
            }
          },
          undefined,
        );

  useEffect(() => {
    setCommitMsg(suggestion);
  }, [suggestion]);

  const toggleFile = (path: string) => {
    const next = new Set(selected);
    next.has(path) ? next.delete(path) : next.add(path);
    setSelected(next);
  };

  const stageFiles = (paths: string[]) =>
    exclusive(
      "staging",
      async () => {
        setActionError("");
        try {
          await mutate(() => gitApi.stage({ files: paths, repo }), "Stage failed");
          setSelected(new Set());
        } catch (e: any) {
          setActionError(e.message || "Stage failed");
        }
        await refresh();
      },
      undefined,
    );

  /**
   * Resolves true once the commit landed. A failed commit (hook rejection,
   * nothing staged) never pushes and keeps the message for another try.
   */
  const commit = (push = false): Promise<boolean> => {
    if (!commitMsg.trim()) return Promise.resolve(false);
    return exclusive(
      "committing",
      async () => {
        setActionError("");
        try {
          await mutate(() => gitApi.commit({ message: commitMsg, repo }), "Commit failed");
        } catch (e: any) {
          setActionError(e.message || "Commit failed");
          return false;
        }
        setCommitMsg("");
        if (push) {
          setLoading("pushing");
          try {
            await mutate(() => gitApi.push({ repo }), "Push failed");
          } catch (e: any) {
            setActionError(e.message || "Push failed");
          }
        }
        await refresh();
        return true;
      },
      false,
    );
  };

  return {
    files,
    branch,
    branches,
    suggestion,
    selected,
    toggleFile,
    commitMsg,
    setCommitMsg,
    loading,
    checkoutError,
    setCheckoutError,
    actionError,
    setActionError,
    refresh,
    stageFiles,
    commit,
    checkout,
  };
}
