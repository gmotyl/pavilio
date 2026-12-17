import { useQuery } from "@tanstack/react-query";
import { useCallback } from "react";
import { projectsQueries } from "../../lib/query/keys";
import { failureMessage } from "./readErrorMessage";

export interface PlanFile {
  source: string;
  filename: string;
  absolutePath: string;
  modified: number;
  /** Set when the file lives under projectsDir; null for external (.kilo / ~/.claude) files. */
  relativeToProjectsDir: string | null;
}

/** One legacy (flat) plans source: a directory of `.md` plan files. */
export interface LegacyPlanSource {
  id: string;
  label: string;
  absoluteRoot: string;
  files: PlanFile[];
}

/** One Markdown artifact of an OpenSpec change (proposal/design/tasks, or a delta spec). */
export interface PlanArtifact {
  kind: "proposal" | "design" | "tasks" | "spec";
  /** Capability name for delta specs; null for proposal/design/tasks. */
  capability: string | null;
  filename: string;
  absolutePath: string;
  modified: number;
  relativeToProjectsDir: string | null;
}

/** One change directory within a single OpenSpec source. */
export interface ChangeRecord {
  /** Stable change identifier — the change dir name, shared across sources. */
  changeId: string;
  source: string;
  /** active = under changes/; archived = under changes/archive/. Derived from directory. */
  status: "active" | "archived";
  archiveDate: string | null;
  /** Trimmed `title` of the change's proposal.md frontmatter; null when absent, blank or unreadable. */
  title: string | null;
  artifacts: PlanArtifact[];
}

/** An OpenSpec plans source: a project store or a linked repo's `openspec/` tree. */
export interface OpenSpecPlanSource {
  id: string;
  label: string;
  kind: "openspec";
  mode: "native" | "store";
  openspecDir: string;
  changes: ChangeRecord[];
  /**
   * Set when repos.json configures this source but `openspecDir` does not exist
   * — almost always a wrong `openspec.root`. Rendered as a warning group so the
   * typo is visible instead of looking like an empty backend.
   */
  missing?: true;
}

/**
 * An `openspec` entry in repos.json the server refused to resolve — unknown mode,
 * or a root escaping its repository/project. It has no directory to list: the
 * point is to show the user the config that was rejected and why.
 */
export interface InvalidOpenSpecPlanSource {
  id: string;
  label: string;
  kind: "openspec-error";
  /** The `root` exactly as written in repos.json; null when none was given. */
  configuredRoot: string | null;
  message: string;
}

export type PlanSource = LegacyPlanSource | OpenSpecPlanSource | InvalidOpenSpecPlanSource;

/** Narrow a plans source to its OpenSpec variant (carries `changes`, not `files`). */
export function isOpenSpecSource(s: PlanSource): s is OpenSpecPlanSource {
  return (s as OpenSpecPlanSource).kind === "openspec";
}

/** Narrow a plans source to a rejected OpenSpec config (no directory, no files). */
export function isInvalidOpenSpecSource(s: PlanSource): s is InvalidOpenSpecPlanSource {
  return (s as InvalidOpenSpecPlanSource).kind === "openspec-error";
}

export interface PlansTreeResponse {
  project: string;
  sources: PlanSource[];
  /** The tree reads a linked repo's OpenSpec root, even one listing no change yet. */
  readsLinkedRepos: boolean;
}

/**
 * The project's plans tree, from the query cache: a revisit or a switch back to the project shows
 * it at once, and the realtime bridge refetches it when a file under the plans root (or
 * `repos.json`) changes. `refresh` asks again on demand.
 */
export function usePlansTree(projectName: string | undefined) {
  const tree = useQuery({ ...projectsQueries.plans(projectName ?? ""), enabled: !!projectName });
  const { refetch } = tree;
  const refresh = useCallback(() => void refetch(), [refetch]);
  return {
    data: tree.data ?? null,
    loading: !!projectName && tree.isPending,
    error: tree.error ? failureMessage(tree.error) : null,
    refresh,
  };
}

/** Whether the cached tree lists `absolutePath` as a file outside the projects root (a linked repo's). */
function listsAsLinked(tree: PlansTreeResponse, absolutePath: string | null): boolean {
  for (const source of tree.sources) {
    const files = isOpenSpecSource(source)
      ? source.changes.flatMap((c) => c.artifacts)
      : isInvalidOpenSpecSource(source)
        ? []
        : source.files;
    const file = files.find((f) => f.absolutePath === absolutePath);
    if (file) return file.relativeToProjectsDir === null;
  }
  return false;
}

/**
 * The content of the plan open in the Plans tab, by the absolute path the tree lists, from the
 * query cache; the realtime bridge refreshes it when that file changes. A file the cached tree
 * lists in a linked repo gets no such push, so its read is timed instead (re-read on a revisit
 * after 30 s). A failed read reports its error only while nothing was read: a failed refresh keeps
 * the page as it is.
 */
export function usePlanFile(projectName: string, absolutePath: string | null) {
  // Reads the tree the tab already holds; never fetches it.
  const { data: linked = false } = useQuery({
    ...projectsQueries.plans(projectName),
    enabled: false,
    select: (tree) => listsAsLinked(tree, absolutePath),
  });
  const read = useQuery({
    ...projectsQueries.planFile(projectName, absolutePath ?? "", linked),
    enabled: !!absolutePath,
  });
  return {
    content: read.data?.content ?? null,
    error: read.data === undefined && read.error ? failureMessage(read.error) : null,
  };
}
