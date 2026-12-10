import { useEffect, useRef, useState } from "react";
import { ApiError, bodyError } from "../../lib/api/client";
import { gitApi } from "../../lib/api/git";
import { useWebSocket } from "../realtime/useWebSocket";

export interface GitFile {
  status: string;
  path: string;
}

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
 */
export function useGitChanges(repo?: string, { branches: listBranches = true }: { branches?: boolean } = {}) {
  const [files, setFiles] = useState<GitFile[]>([]);
  const [branch, setBranch] = useState("");
  const [branches, setBranches] = useState<string[]>([]);
  const [suggestion, setSuggestion] = useState("");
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

  const refresh = async () => {
    // Shape-checked: the Code view mounts this with every checkout, so an odd answer must not throw.
    // A non-2xx or unparsable answer reads as `null`; a network failure still rejects the refresh.
    const orNull = (p: Promise<unknown>) =>
      p.catch((e: unknown) => {
        if (e instanceof ApiError || e instanceof SyntaxError) return null;
        throw e;
      });
    const [status, head, suggest] = (await Promise.all([gitApi.status(repo), gitApi.branch(repo), gitApi.suggestMessage(repo)].map(orNull))) as [
      unknown,
      { branch?: unknown } | null,
      { suggestion?: unknown } | null,
    ];
    if (Array.isArray(status)) setFiles(status);
    if (typeof head?.branch === "string") setBranch(head.branch);
    if (typeof suggest?.suggestion === "string") setSuggestion(suggest.suggestion);
  };

  const fetchBranches = async () => {
    if (!listBranches) return;
    try {
      setBranches((await gitApi.branches(repo)).branches);
    } catch {}
  };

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
              setBranch(data.branch);
              // A stage/commit/push error belongs to the branch just left.
              setActionError("");
              await refresh();
              await fetchBranches();
            } catch (e: any) {
              setCheckoutError(e.message || "Checkout failed");
            }
          },
          undefined,
        );

  const { lastMessage } = useWebSocket();

  useEffect(() => {
    refresh().catch(() => {});
    fetchBranches();
  }, [repo]);

  // A commit/push from anywhere leaves the list stale. Only git-change is
  // honoured: sync-status fires on every tick and would refetch for nothing.
  useEffect(() => {
    if (lastMessage?.type !== "git-change") return;
    refresh().catch(() => {});
    fetchBranches();
  }, [lastMessage]);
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
        await refresh().catch(() => {});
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
        await refresh().catch(() => {});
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
