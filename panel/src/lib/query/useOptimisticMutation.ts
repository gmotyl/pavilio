import {
  hashKey,
  useMutation,
  type QueryClient,
  useQueryClient,
  type QueryKey,
  type UseMutationResult,
} from "@tanstack/react-query";

/**
 * Optimistic writes still pending, per client and per query key. Counted by hand rather than with
 * `isMutating`: query-core awaits `onSettled` before it marks a mutation settled, so two writes
 * answered in the same tick would each still see the other as pending and neither would
 * invalidate. Scoped per client so separate caches (e.g. one per test) never share a count.
 */
const pendingWrites = new WeakMap<QueryClient, Map<string, number>>();

function pendingOn(client: QueryClient): Map<string, number> {
  let counts = pendingWrites.get(client);
  if (!counts) {
    counts = new Map();
    pendingWrites.set(client, counts);
  }
  return counts;
}

interface OptimisticContext<TData> {
  snapshot: TData | undefined;
}

/**
 * A mutation that writes its expected outcome into the cache before the server answers.
 *
 * On mutate, in-flight reads of `queryKey` are cancelled (so a stale answer cannot overwrite the
 * patch) and the cache is set to `patch(old, vars)`. On failure the cache returns to the snapshot
 * taken before the patch and `onError` runs. Either way, the key is invalidated once the last
 * pending mutation on it settles, so the server's view replaces the guess — not earlier, or a
 * refetch would briefly show the server without a later write still in flight.
 *
 * `mutationKey` names the mutation (e.g. for `useMutationState`); it defaults to `queryKey`. What
 * counts as a pending write on the key is every `useOptimisticMutation` on the same `queryKey`.
 */
export function useOptimisticMutation<TData, TVars>(opts: {
  queryKey: QueryKey;
  mutationKey?: QueryKey;
  mutationFn: (vars: TVars) => Promise<unknown>;
  patch: (old: TData | undefined, vars: TVars) => TData | undefined;
  onError?: (err: unknown, vars: TVars) => void;
}): UseMutationResult<unknown, unknown, TVars> {
  const { queryKey, mutationKey = queryKey, mutationFn, patch, onError } = opts;
  const client = useQueryClient();

  return useMutation<unknown, unknown, TVars, OptimisticContext<TData>>({
    mutationKey,
    mutationFn,
    onMutate: async (vars) => {
      // Counted before the first await, so a write is pending from the moment it starts.
      const counts = pendingOn(client);
      const hash = hashKey(queryKey);
      counts.set(hash, (counts.get(hash) ?? 0) + 1);
      await client.cancelQueries({ queryKey });
      const snapshot = client.getQueryData<TData>(queryKey);
      client.setQueryData<TData>(queryKey, (old) => patch(old, vars));
      return { snapshot };
    },
    onError: (err, vars, context) => {
      if (context) {
        // `setQueryData(key, undefined)` is a no-op, so an empty snapshot is restored by removing
        // the query the patch created.
        if (context.snapshot === undefined) client.removeQueries({ queryKey, exact: true });
        else client.setQueryData<TData>(queryKey, context.snapshot);
      }
      onError?.(err, vars);
    },
    // Decremented synchronously, so of writes settling in the same tick exactly one sees zero.
    onSettled: () => {
      const counts = pendingOn(client);
      const hash = hashKey(queryKey);
      const left = (counts.get(hash) ?? 1) - 1;
      if (left > 0) {
        counts.set(hash, left);
        return undefined;
      }
      counts.delete(hash);
      return client.invalidateQueries({ queryKey });
    },
  });
}
