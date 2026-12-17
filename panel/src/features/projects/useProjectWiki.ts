import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { filesQueries } from "../../lib/query/keys";
import { useWebSocket } from "../realtime/useWebSocket";
import { readErrorMessage } from "./readErrorMessage";
import type { WikiPageInfo, WikiTree } from "../../../shared/wiki/tree-types";
import { projectsApi } from "../../lib/api/projects";

export type { WikiPageInfo, WikiTree };

/**
 * The wiki tab's tree (`projectsApi.wiki`). Every path in it is
 * project-relative with `.md` (`wiki/concepts/x.md`). Refreshes when a file
 * under the project's `wiki/` changes, so pages an ingest writes appear live.
 */
export function useProjectWiki(projectName: string) {
  const { lastMessage } = useWebSocket();
  const [data, setData] = useState<WikiTree | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Only the latest request may land: a slower answer for a previous project (or an older
  // refresh of this one) is dropped.
  const latest = useRef(0);

  const refresh = useCallback(async () => {
    const id = ++latest.current;
    if (!projectName) {
      setLoading(false);
      return;
    }
    const current = () => latest.current === id;
    setLoading(true);
    setError(null);
    try {
      // An error status rejects with the body's `error`, else `HTTP <status>`.
      const tree = await projectsApi.wiki(projectName);
      if (current()) setData(tree);
    } catch (e) {
      if (current()) setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (current()) setLoading(false);
    }
  }, [projectName]);

  useEffect(() => {
    // Another project's tree must never show under this one, not even while loading.
    setData(null);
    setError(null);
    refresh();
  }, [refresh]);

  useEffect(() => {
    if (lastMessage?.type !== "file-change") return;
    const changed = lastMessage.path as string | undefined;
    if (!changed || changed.includes(`${projectName}/wiki/`)) refresh();
  }, [lastMessage, projectName, refresh]);

  return { data, loading, error, refresh };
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
