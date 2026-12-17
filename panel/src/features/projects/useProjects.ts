import { type QueryClient, useQuery } from "@tanstack/react-query";
import type { ProjectKind } from "../../../shared/projects/kind";
import { projectsQueries } from "../../lib/query/keys";
import { queryClient } from "../../lib/query/queryClient";

export interface RepoEntry {
  name: string;
  path: string;
  /** Whether the `~`-expanded path is a directory on this machine (server-derived). */
  present: boolean;
  /** repos.json names a remote, so the panel can clone it; the URL stays on the server. */
  cloneable?: boolean;
}

export interface Project {
  name: string;
  path: string;
  hasIndex: boolean;
  hasNotes: boolean;
  hasProgress: boolean;
  hasPlans: boolean;
  hasWiki: boolean;
  latestProgressDate: string | null;
  kind: ProjectKind;
  lastActivity: string | null; // YYYY-MM-DD
  repos: RepoEntry[];
  /** Project group from PROJECT.md frontmatter; absent until discovery reports it. */
  group?: string | null;
}

/**
 * Refetch the project list in every mounted `useProjects` now, instead of waiting for the
 * realtime bridge — e.g. right after the panel created or restored a project and is about to
 * navigate to it. Invalidates the whole `projects` domain (list and per-project reads); the
 * promise settles once every active read in that domain has refetched — the per-project ones
 * (e.g. an open project's detail) too, not just the list. `client` defaults to the app's cache, so
 * a plain function or a module can call it too; a test passes the client it renders against.
 */
export function refreshProjects(client: QueryClient = queryClient): Promise<void> {
  return client.invalidateQueries({ queryKey: ["projects"] });
}

const NO_PROJECTS: Project[] = [];

/**
 * The live project list, shared by every consumer through the query cache: one request however
 * many mount together, kept fresh by the realtime bridge. Empty until the first answer; a failed
 * refetch keeps the last list.
 */
export function useProjects(): Project[] {
  return useQuery(projectsQueries.list()).data ?? NO_PROJECTS;
}
