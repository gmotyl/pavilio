import { useQuery } from "@tanstack/react-query";
import { scriptsQueries } from "../../lib/query/keys";

// Keep in sync with panel/server/routes/scripts.ts
export interface ScriptEntry {
  id: string;
  label: string;
  description: string;
  script: string;
  outputMatch?: string;
  icon?: string;
  timeoutSec?: number;
  /**
   * Optional argv passed to the script. Defaults to [projectName].
   * Strings may contain placeholders: {project}, {exportsDir}, {repo}
   * which are substituted at run time.
   */
  args?: string[];
}

/** The scripts list of an answer; anything else (a body without one) is no scripts. */
function scriptsOf(data: unknown): ScriptEntry[] {
  const scripts = data !== null && typeof data === "object" && "scripts" in data ? data.scripts : undefined;
  return Array.isArray(scripts) ? (scripts as ScriptEntry[]) : [];
}

/**
 * The workspace scripts, from the query cache. A failed read (non-2xx included) shows no
 * scripts, as before the cache.
 */
export function useWorkspaceScripts(): { scripts: ScriptEntry[]; loading: boolean } {
  const { data, isPending, isError } = useQuery({ ...scriptsQueries.list(), select: scriptsOf });
  return { scripts: isError ? [] : (data ?? []), loading: isPending };
}
