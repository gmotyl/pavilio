import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { PrFilter, PrFilterPreset } from "../../preferences/declarations";
import type { Forge, PullRequest, Unavailable } from "../../../server/lib/prs/provider";

export type { PullRequest };

export interface UnavailableRepo {
  repo: string;
  reason: Unavailable;
  /** The origin host, when the server knows it (`unknown-forge`, `glab-*`). */
  host?: string;
}

export interface PrsResponse {
  prs: PullRequest[];
  unavailable: UnavailableRepo[];
}

export type PresetCounts = Record<PrFilterPreset, number>;

/** Each PR is compared against its own viewer; an empty viewer (unknown) never matches. */
const matchesPreset = (p: PullRequest, preset: PrFilterPreset): boolean =>
  preset === "mine"
    ? p.viewer !== "" && p.author === p.viewer
    : preset === "review"
      ? p.viewer !== "" && p.reviewers.includes(p.viewer)
      : true;

/** The PRs a filter shows, and each preset's count under the same author narrowing. */
export function filterPrs(prs: PullRequest[], filter: PrFilter): { prs: PullRequest[]; counts: PresetCounts } {
  const byAuthor = filter.author ? prs.filter((p) => p.author === filter.author) : prs;
  return {
    prs: byAuthor.filter((p) => matchesPreset(p, filter.preset)),
    counts: {
      mine: byAuthor.filter((p) => matchesPreset(p, "mine")).length,
      review: byAuthor.filter((p) => matchesPreset(p, "review")).length,
      all: byAuthor.length,
    },
  };
}

/** A view entry refetches only past this age; the server caches lists for a minute anyway. */
const FRESH_MS = 15_000;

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
  /** PRs awaiting my review, regardless of the author narrowing — the PRs pill count. */
  reviewRequested: number;
  /** Distinct authors, sorted, for the author select. */
  authors: string[];
  unavailable: UnavailableRepo[];
  loading: boolean;
  /** This project's list has arrived at least once; a revalidate keeps it true. */
  loaded: boolean;
  error: string | null;
  reload: () => void;
  /** Refetch unless the last request is younger than FRESH_MS; for view entry and opening a picker. */
  revalidate: () => void;
}

export function usePrs(project: string, filter: PrFilter): PrsState {
  // Tagged with its project: the tab stays mounted across project switches, so an
  // untagged body would show the previous project's PRs until (or unless) the next arrives.
  const [loaded, setLoaded] = useState<{ project: string; body: PrsResponse } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const startedAt = useRef(0);

  useEffect(() => {
    let cancelled = false;
    startedAt.current = Date.now();
    setLoading(true);
    setError(null);
    fetch(`/api/prs?project=${encodeURIComponent(project)}`)
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return (await res.json()) as PrsResponse;
      })
      .then((body) => {
        if (cancelled) return;
        setLoaded({ project, body });
      })
      .catch((e: unknown) => {
        if (!cancelled) setError(e instanceof Error ? e.message : String(e));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [project, attempt]);

  const reload = useCallback(() => setAttempt((n) => n + 1), []);
  const revalidate = useCallback(() => {
    if (Date.now() - startedAt.current >= FRESH_MS) reload();
  }, [reload]);

  const data = loaded?.project === project ? loaded.body : null;

  const all = useMemo(() => data?.prs ?? [], [data]);
  const identityUnknown = useMemo<Forge[]>(() => [...new Set(all.filter((p) => p.viewer === "").map((p) => p.forge))], [all]);
  // When no PR has a viewer, Mine / Review requested would match nothing and read as "none": list everything instead.
  const noViewer = all.length > 0 && all.every((p) => p.viewer === "");
  const effective = useMemo<PrFilter>(() => (noViewer ? { ...filter, preset: "all" } : filter), [noViewer, filter]);
  const filtered = useMemo(() => filterPrs(all, effective), [all, effective]);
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
    loading,
    loaded: data !== null,
    error,
    reload,
    revalidate,
  };
}
