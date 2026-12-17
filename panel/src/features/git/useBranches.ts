import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import type { RemoteBranch } from "../../../shared/api/git";
import { gitQueries, gitRepoKey } from "../../lib/query/keys";

export type { RemoteBranch };

const NONE: never[] = [];

/**
 * Local and remote branches of one checkout, plus `fetch()` (`git fetch` all remotes, then
 * re-list). Checkout itself stays in `useGitChanges`, which serialises git mutations.
 *
 * The listing is the cached `gitQueries.branches` read: the realtime bridge refreshes it on
 * `git-change`, a root change reads the new root's key, and the cache keeps only the newest
 * request's answer (a refetch cancels the one in flight), so a slow or older answer never lands
 * on a newer one or on another root. A failed listing keeps the last good one.
 */
export function useBranches(root: string | null) {
  const client = useQueryClient();
  const { data } = useQuery({ ...gitQueries.branches(root ?? ""), enabled: !!root });
  // Only observed, never run from here: `fetch()` runs it (see `gitQueries.remoteFetch`).
  const remote = useQuery({ ...gitQueries.remoteFetch(root ?? ""), enabled: false });
  const fetching = !!root && remote.fetchStatus === "fetching";

  const fetchRemotes = useCallback(
    async (opts?: { ifStaleMs?: number }) => {
      if (!root) return;
      const options = gitQueries.remoteFetch(root);
      const last = client.getQueryState(options.queryKey);
      if (opts?.ifStaleMs !== undefined && last?.data !== undefined && Date.now() - last.dataUpdatedAt < opts.ifStaleMs) return;
      try {
        // A fetch already running for this root is joined, not repeated.
        await client.fetchQuery({ ...options, staleTime: 0 });
      } catch {
        // Shown through the observed query's error; last-good branches stay.
        return;
      }
      // The refs moved: re-list. The refetch cancels any listing issued before it, so a
      // pre-fetch answer can't land after the post-fetch one.
      await client.invalidateQueries({ queryKey: gitRepoKey(root) });
    },
    [client, root],
  );

  return {
    current: (root && data?.current) || null,
    local: (root && data?.local) || NONE,
    remote: (root && data?.remote) || NONE,
    fetchedAt: root && remote.data !== undefined ? remote.dataUpdatedAt : null,
    fetching,
    // A running fetch clears the last one's failure, as it did before the cache.
    fetchError: root && !fetching && remote.error ? remote.error.message || "Fetch failed" : "",
    fetch: fetchRemotes,
  };
}
