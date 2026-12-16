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
 * taken before the patch and `onError` runs. Either way, the key is invalidated once settled, so
 * the server's view replaces the guess.
 */
export function useOptimisticMutation<TData, TVars>(opts: {
  queryKey: QueryKey;
  mutationFn: (vars: TVars) => Promise<unknown>;
  patch: (old: TData | undefined, vars: TVars) => TData | undefined;
  onError?: (err: unknown, vars: TVars) => void;
}): UseMutationResult<unknown, unknown, TVars> {
  const { queryKey, mutationFn, patch, onError } = opts;
  const client = useQueryClient();

  return useMutation<unknown, unknown, TVars, OptimisticContext<TData>>({
    mutationFn,
    onMutate: async (vars) => {
      await client.cancelQueries({ queryKey });
      const snapshot = client.getQueryData<TData>(queryKey);
      client.setQueryData<TData>(queryKey, (old) => patch(old, vars));
      return { snapshot };
    },
    onError: (err, vars, context) => {
      if (context) client.setQueryData<TData>(queryKey, context.snapshot);
      onError?.(err, vars);
    },
    onSettled: () => client.invalidateQueries({ queryKey }),
  });
}
