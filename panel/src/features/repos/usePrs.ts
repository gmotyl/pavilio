import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useMemo } from "react";
import { statusMessage } from "../../lib/api/client";
import { prsQueries, type UnavailableRepo } from "../../lib/query/keys";
import type { PrFilter } from "../../preferences/declarations";
import type { Forge, PullRequest } from "../../../server/lib/prs/provider";
import { hasNoViewer, matchesPreset, searchPrs, type PresetCounts } from "./prSearch";

export type { PullRequest };
export type { PrsResponse, UnavailableRepo } from "../../lib/query/keys";

export interface PrsState {
  /** Forges with at least one PR whose viewer is unknown: Mine / Review requested can't see those PRs. */
  identityUnknown: Forge[];
  /** Distinct known viewers across the PRs, for the "you" label in the author select. */
  viewers: string[];
  /** No PR has a known viewer: the personal presets are unavailable. */
  noViewer: boolean;
  /** Every open PR, unfiltered. */
  all: PullRequest[];
  /** The PRs `filter` selects. */
  prs: PullRequest[];
  counts: PresetCounts;
  /** PRs awaiting my review, regardless of the repo and author narrowing — the PRs pill count. */
  reviewRequested: number;
  /** Distinct authors, sorted, for the author select. */
  authors: string[];
  unavailable: UnavailableRepo[];
  loading: boolean;
  /** This project's list has arrived at least once; a revalidate keeps it true. */
  loaded: boolean;
  error: string | null;
  reload: () => void;
  /** Refetch unless the cached list is still fresh (15 s); for view entry and opening a picker. */
  revalidate: () => void;
}

export function usePrs(project: string, filter: PrFilter): PrsState {
  // Keyed by project: the tab stays mounted across project switches, and another project's list
  // never stands in for this one's while it loads.
  const client = useQueryClient();
  const query = useQuery(prsQueries.list(project));
  const { refetch } = query;
  const data = query.data ?? null;

  const reload = useCallback(() => void refetch(), [refetch]);
  // Fetches only once the cached list is stale; a list younger than 15 s answers from the cache.
  const revalidate = useCallback(() => void client.prefetchQuery(prsQueries.list(project)), [client, project]);

  const all = useMemo(() => data?.prs ?? [], [data]);
  const identityUnknown = useMemo<Forge[]>(() => [...new Set(all.filter((p) => p.viewer === "").map((p) => p.forge))], [all]);
  const noViewer = hasNoViewer(all);
  const filtered = useMemo(() => searchPrs(all, filter, ""), [all, filter]);
  const reviewRequested = useMemo(() => all.filter((p) => matchesPreset(p, "review")).length, [all]);
  const viewers = useMemo(() => [...new Set(all.map((p) => p.viewer).filter(Boolean))], [all]);
  const authors = useMemo(() => [...new Set(all.map((p) => p.author))].sort(), [all]);

  return {
    identityUnknown,
    viewers,
    noViewer,
    all,
    prs: filtered.prs,
    counts: filtered.counts,
    reviewRequested,
    authors,
    unavailable: data?.unavailable ?? [],
    loading: query.isFetching,
    loaded: data !== null,
    // An error clears while a retry runs, as it did before the cache.
    error: query.error && !query.isFetching ? statusMessage(query.error) : null,
    reload,
    revalidate,
  };
}
