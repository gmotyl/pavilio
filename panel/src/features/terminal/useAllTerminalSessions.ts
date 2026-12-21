import { useEffect, useRef, useState } from "react";
import type { SessionMeta } from "./useTerminalSessions";
import { useTerminalOrdering } from "./useTerminalOrdering";
import { getSessions, refreshSessions, subscribeSessions } from "./sessionStore";
import { ALL_SCOPE } from "./allScope";

/**
 * The tab's cross-project session list, plus this consumer's own ordering of it.
 *
 * The list comes from `sessionStore` — one fetch, one poll and one realtime
 * refetch for the whole tab, however many surfaces read it. The ordering stays
 * here rather than in the store: it is reducer-plus-localStorage state, and each
 * mounted consumer keeps its own (see `design.md` §4).
 *
 * Only the terminals page, the one consumer that changes the ordering, passes
 * `persist: true`. The list-only ones (sidebar, notifier, favicon, time
 * tracking, a project tab's drawer list) all mount for the whole session with
 * the state they read at mount; writing it back on their next sync would
 * overwrite the page's grid with a stale one — re-seating a session the page
 * has minimised, which the next hydration then reads as no longer minimised.
 */
export function useAllTerminalSessions({ persist = false }: { persist?: boolean } = {}) {
  const [sessions, setSessions] = useState<SessionMeta[]>(getSessions);

  // Same ordering model as a per-project surface, under the `__all__` scope —
  // so Ctrl+drag merge/join/split and the preset picker commit here too.
  const ordering = useTerminalOrdering(ALL_SCOPE, sessions, { persist });
  const { syncIds } = ordering;

  // The store republishes the same array reference while nothing moved, so a
  // quiet poll tick or realtime frame costs this consumer no render at all.
  //
  // The sync runs in the publish itself, not in an effect keyed off `sessions`:
  // the ordering's restore re-sync (see `restorePending`) reconciles against the
  // ids this scope last synced, and it can fire between a publish and the render
  // that would run such an effect — pruning against the list before the restore.
  const listSeen = useRef(false);
  useEffect(
    () =>
      subscribeSessions((next) => {
        setSessions(next);
        // An empty list before the store's first load means "not known yet", not "no
        // terminals open" — and syncing it would merge the stored order and tiling
        // down to nothing, discarding the saved grid a moment before the real list
        // arrives. Once a list has been seen, an empty one is a genuine close-all and
        // must sync.
        if (next.length === 0 && !listSeen.current) return;
        listSeen.current = true;
        syncIds(next.map((s) => s.id));
      }),
    [syncIds],
  );

  return {
    sessions: ordering.orderedSessions,
    // Tab-wide: one refetch serves every consumer, and it resolves once the new
    // list has been published to all of them.
    refresh: refreshSessions,
    reorder: ordering.reorder,
    // A plain drag swaps identity in the order *and* in the layout, matching
    // the per-project surface's swapSessions.
    tiles: ordering.tiles,
    placeTiles: ordering.placeTiles,
    applyPreset: ordering.applyPreset,
    // Minimised per `__all__`: the global page hides a session without hiding it
    // in its project's tab.
    minimisedIds: ordering.minimisedIds,
    minimise: ordering.minimise,
    restore: ordering.restore,
    filter: ordering.filter,
  };
}
