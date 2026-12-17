import { useQuery } from "@tanstack/react-query";
import { useCallback } from "react";
import { filesQueries, projectsQueries } from "../../lib/query/keys";
import { failureMessage, readErrorMessage } from "./readErrorMessage";
import type { WikiPageInfo, WikiTree } from "../../../shared/wiki/tree-types";

export type { WikiPageInfo, WikiTree };

/**
 * The wiki tab's tree (`projectsApi.wiki`), from the query cache. Every path in it is
 * project-relative with `.md` (`wiki/concepts/x.md`). The realtime bridge refetches it when a file
 * under the project's `wiki/` changes, so pages an ingest writes appear live; a revisit shows it at
 * once. Keyed by project, so another project's tree never shows under this one.
 */
export function useProjectWiki(projectName: string) {
  const tree = useQuery({ ...projectsQueries.wiki(projectName), enabled: !!projectName });
  const { refetch } = tree;
  const refresh = useCallback(() => void refetch(), [refetch]);
  return {
    data: tree.data ?? null,
    loading: !!projectName && tree.isPending,
    error: tree.error ? failureMessage(tree.error) : null,
    refresh,
  };
}

/**
 * One wiki page's source through the files API the markdown viewer reads
 * (`/api/files/read/<project>/wiki/...md`), from the query cache; the realtime
 * bridge refreshes it when the page changes.
 */
export function useWikiPage(file: string | null) {
  const page = useQuery({ ...filesQueries.read(file ?? ""), enabled: !!file });
  return {
    content: page.data?.content ?? null,
    absolutePath: page.data?.absolutePath ?? "",
    error: page.error ? readErrorMessage(page.error) : null,
  };
}
