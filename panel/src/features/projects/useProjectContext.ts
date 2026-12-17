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

/**
 * The content of the file open in the Context tab, by absolute path, from the query cache; the
 * realtime bridge refreshes it when that file changes. A failed read reports its error only while
 * nothing was read: a failed refresh keeps the page as it is.
 */
export function useContextFile(projectName: string, absolutePath: string | null) {
  const read = useQuery({
    ...projectsQueries.contextFile(projectName, absolutePath ?? ""),
    enabled: !!absolutePath,
  });
  return {
    content: read.data?.content ?? null,
    error: read.data === undefined && read.error ? failureMessage(read.error) : null,
  };
}
