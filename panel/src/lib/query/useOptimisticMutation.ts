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

/**
 * An optimistic write whose patch is in the cache, in the order the patches were applied:
 * `snapshot` is the cache just before its own patch.
 */
interface PendingPatch {
  snapshot: unknown;
  apply: (old: unknown) => unknown;
}

/** Patches still pending, per client and per query key, oldest first. */
const pendingPatches = new WeakMap<QueryClient, Map<string, PendingPatch[]>>();

function patchesOn(client: QueryClient, hash: string): PendingPatch[] {
  let byKey = pendingPatches.get(client);
  if (!byKey) {
    byKey = new Map();
    pendingPatches.set(client, byKey);
  }
  let patches = byKey.get(hash);
  if (!patches) {
    patches = [];
    byKey.set(hash, patches);
  }
  return patches;
}

/** Drops `entry` from its key's pending patches (a no-op once dropped). */
function dropPatch(client: QueryClient, hash: string, entry: PendingPatch): void {
  const byKey = pendingPatches.get(client);
  const patches = byKey?.get(hash);
  const at = patches?.indexOf(entry) ?? -1;
  if (!byKey || !patches || at < 0) return;
  patches.splice(at, 1);
  if (patches.length === 0) {
    byKey.delete(hash);
    lastWrites.get(client)?.delete(hash);
  }
}

/**
 * The value these hooks last wrote into the cache, per client and per query key, while patches are
 * pending on it. A cache that no longer holds it was written from outside (a refetch, a push).
 */
const lastWrites = new WeakMap<QueryClient, Map<string, unknown>>();

/** Writes `data` into the cache (removing the query for `undefined`) and remembers what was stored. */
function writeCache(client: QueryClient, queryKey: QueryKey, hash: string, data: unknown): void {
  // `setQueryData(key, undefined)` is a no-op, so an empty result is restored by removing the
  // query the patch created.
  if (data === undefined) client.removeQueries({ queryKey, exact: true });
  else client.setQueryData(queryKey, data);
  let byKey = lastWrites.get(client);
  if (!byKey) {
    byKey = new Map();
    lastWrites.set(client, byKey);
  }
  // Read back rather than kept: structural sharing may store an older, equal reference.
  byKey.set(hash, client.getQueryData(queryKey));
}

const unchanged = (old: unknown): unknown => old;

/**
 * When data from outside replaced the last value these hooks wrote, that data becomes the base of
 * every pending patch and those patches count as already in it: it is the server's view, which
 * reflects them or soon will, and a patch cannot be taken back out of data the hook did not write.
 * A failure then rebuilds on top of the outside data instead of discarding it.
 */
function absorbOutsideData(client: QueryClient, queryKey: QueryKey, hash: string): void {
  const patches = pendingPatches.get(client)?.get(hash);
  const byKey = lastWrites.get(client);
  if (!patches?.length || !byKey?.has(hash)) return;
  const current = client.getQueryData(queryKey);
  if (Object.is(current, byKey.get(hash))) return;
  for (const p of patches) {
    p.snapshot = current;
    p.apply = unchanged;
  }
  byKey.set(hash, current);
}

interface OptimisticContext {
  entry: PendingPatch;
}

/**
 * A mutation that writes its expected outcome into the cache before the server answers.
 *
 * On mutate, in-flight reads of `queryKey` are cancelled (so a stale answer cannot overwrite the
 * patch) and the cache is set to `patch(old, vars)`. On failure the cache returns to the snapshot
 * taken before the oldest pending patch, the patches of the other writes still pending on the key
 * are re-applied in the order they started, and `onError` runs. Data written into the key from
 * outside while writes are pending (a refetch, a push) is never discarded: it becomes the new base,
 * and the patches pending when it landed count as already in it — so a failed write that started
 * before it stays visible until the settle-time invalidate brings the server's view.
 *
 * Either way, the key is invalidated once the last pending mutation on it settles, so the
 * server's view replaces the guess — not earlier, or a refetch would briefly show the server
 * without a later write still in flight.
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

  return useMutation<unknown, unknown, TVars, OptimisticContext>({
    mutationKey,
    mutationFn,
    onMutate: async (vars) => {
      // Counted before the first await, so a write is pending from the moment it starts.
      const counts = pendingOn(client);
      const hash = hashKey(queryKey);
      counts.set(hash, (counts.get(hash) ?? 0) + 1);
      await client.cancelQueries({ queryKey });
      absorbOutsideData(client, queryKey, hash);
      const entry: PendingPatch = {
        snapshot: client.getQueryData<TData>(queryKey),
        apply: (old) => patch(old as TData | undefined, vars),
      };
      patchesOn(client, hash).push(entry);
      writeCache(client, queryKey, hash, entry.apply(entry.snapshot));
      return { entry };
    },
    onError: (err, vars, context) => {
      if (context) {
        const hash = hashKey(queryKey);
        absorbOutsideData(client, queryKey, hash);
        const patches = pendingPatches.get(client)?.get(hash) ?? [];
        // Rebuilt from the oldest pending write's snapshot (the failed one's when it is the oldest)
        // so a still-pending write keeps its patch; each survivor's snapshot is rebased on the way.
        let data = (patches[0] ?? context.entry).snapshot;
        dropPatch(client, hash, context.entry);
        for (const other of patches) {
          other.snapshot = data;
          data = other.apply(data);
        }
        if (patches.length > 0) writeCache(client, queryKey, hash, data);
        else if (data === undefined) client.removeQueries({ queryKey, exact: true });
        else client.setQueryData(queryKey, data);
      }
      onError?.(err, vars);
    },
    // Decremented synchronously, so of writes settling in the same tick exactly one sees zero.
    onSettled: (_data, _err, _vars, context) => {
      const hash = hashKey(queryKey);
      if (context) dropPatch(client, hash, context.entry);
      const counts = pendingOn(client);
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
