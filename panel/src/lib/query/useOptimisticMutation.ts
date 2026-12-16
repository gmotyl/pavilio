import {
  useMutation,
  useQueryClient,
  type QueryKey,
  type UseMutationResult,
} from "@tanstack/react-query";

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
 * `mutationKey` names the mutation (e.g. for `useMutationState`); it must start with `queryKey`,
 * which is what counts it as a mutation on the key. It defaults to `queryKey`.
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
    // A mutation is still pending while its own onSettled runs, so 1 means "this is the last".
    onSettled: () =>
      client.isMutating({ mutationKey: queryKey }) <= 1 ? client.invalidateQueries({ queryKey }) : undefined,
  });
}
