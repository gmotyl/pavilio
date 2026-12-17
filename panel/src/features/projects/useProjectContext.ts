import { useQuery } from "@tanstack/react-query";
import { useCallback } from "react";
import { projectsQueries } from "../../lib/query/keys";
import { failureMessage } from "./readErrorMessage";

export interface ContextSource {
  id: string;
  label: string;
  absoluteRoot: string;
}
export interface ContextFile {
  source: string;
  filename: string;
  absolutePath: string;
  modified: number;
  /** Set when the file lives under projectsDir; null for linked-repo files. */
  relativeToProjectsDir: string | null;
}
export interface AdrFile {
  source: string;
  filename: string;
  absolutePath: string;
  modified: number;
  adrNumber: number | null;
  slug: string;
  /** Set when the file lives under projectsDir; null for linked-repo files. */
  relativeToProjectsDir: string | null;
}
/** Living spec (current behavior of a feature area) under <project>/specs/. */
export type SpecFile = ContextFile;
/** Living OpenSpec capability spec under `<openspec>/specs/<capability>/spec.md`. */
export interface OpenSpecSpecFile {
  source: string;
  capability: string;
  filename: string;
  absolutePath: string;
  modified: number;
  /** Set when the file lives under projectsDir; null for linked-repo files. */
  relativeToProjectsDir: string | null;
}
export interface ContextResponse {
  project: string;
  sources: ContextSource[];
  contexts: ContextFile[];
  adrs: AdrFile[];
  /** Absent from older servers — treat as empty. */
  specs?: SpecFile[];
  /** Living OpenSpec capability specs, grouped by source. Absent from older servers. */
  openspecSpecs?: OpenSpecSpecFile[];
}

/**
 * The project's context listing (CONTEXT files, ADRs, specs), from the query cache: a revisit
 * shows it at once, and the realtime bridge refetches it when one of its files changes.
 * `refresh` asks again on demand.
 */
export function useProjectContext(projectName: string | undefined) {
  const listing = useQuery({ ...projectsQueries.context(projectName ?? ""), enabled: !!projectName });
  const { refetch } = listing;
  const refresh = useCallback(() => void refetch(), [refetch]);
  return {
    data: listing.data ?? null,
    loading: !!projectName && listing.isPending,
    error: listing.error ? failureMessage(listing.error) : null,
    refresh,
  };
}

/** Whether the cached listing lists `absolutePath` as a file outside the projects root (a linked repo's). */
function listsAsLinked(listing: ContextResponse, absolutePath: string | null): boolean {
  const files = [
    ...listing.contexts,
    ...listing.adrs,
    ...(listing.specs ?? []),
    ...(listing.openspecSpecs ?? []),
  ];
  const file = files.find((f) => f.absolutePath === absolutePath);
  return file ? file.relativeToProjectsDir === null : false;
}

/**
 * The content of the file open in the Context tab, by absolute path, from the query cache; the
 * realtime bridge refreshes it when that file changes. A file the cached listing places in a
 * linked repo gets no such push, so its read is timed instead (re-read on a revisit after 30 s).
 * A failed read reports its error only while nothing was read: a failed refresh keeps the page as
 * it is.
 */
export function useContextFile(projectName: string, absolutePath: string | null) {
  // Reads the listing the tab already holds; never fetches it.
  const { data: linked = false } = useQuery({
    ...projectsQueries.context(projectName),
    enabled: false,
    select: (listing) => listsAsLinked(listing, absolutePath),
  });
  const read = useQuery({
    ...projectsQueries.contextFile(projectName, absolutePath ?? "", linked),
    enabled: !!absolutePath,
  });
  return {
    content: read.data?.content ?? null,
    error: read.data === undefined && read.error ? failureMessage(read.error) : null,
  };
}
