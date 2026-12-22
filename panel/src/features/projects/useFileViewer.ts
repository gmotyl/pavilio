import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect } from "react";
import { useSearchParams } from "react-router-dom";
import { ApiError } from "../../lib/api/client";
import { filesQueries } from "../../lib/query/keys";
import { useActiveFile } from "../explorer/useActiveFile";
import {
  clearLastSectionFile,
  writeLastSectionFile,
} from "../shell/lastPath";
import { viewerReadQuery } from "./mockupFiles";
import { SPECIAL_SECTIONS } from "./sections";

interface Options {
  project: string | undefined;
  section: string | undefined;
}

export function useFileViewer({ project, section }: Options) {
  const [searchParams, setSearchParams] = useSearchParams();
  const { setActiveFile } = useActiveFile();

  // The `?file=` param is shared with repoOpenFile on the repos tab and
  // unused on iterm — claim it only for section views (notes, plans,
  // memo, progress, qa). Otherwise our load effect 404s and clears the
  // URL param, which also wipes the repo-search file the user just
  // opened.
  const ownsFileParam = !!section && !SPECIAL_SECTIONS.has(section);
  const selectedFile = ownsFileParam ? searchParams.get("file") : null;
  // The open file's read, from the cache: a file opened before shows at once, and the realtime
  // bridge refreshes it when it changes. A raster mockup is read for its absolute path only (the
  // frame loads it from the raw route); an HTML/SVG mockup's source up to a size cap, for Copy
  // content.
  const read = useQuery({
    ...filesQueries.read(selectedFile ?? "", selectedFile ? viewerReadQuery(selectedFile) : ""),
    enabled: !!selectedFile,
  });
  // A failed read answers the selection with nothing: loading ends, and no path is left behind
  // for speech or the toolbar to point at. A failed refresh keeps the page as it is.
  const content = read.data?.content ?? "";
  const absolutePath = read.data?.absolutePath ?? "";
  const loading = !!selectedFile && read.isPending;

  const setSelectedFile = useCallback(
    (path: string | null) => {
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          if (path) next.set("file", path);
          else next.delete("file");
          return next;
        },
        { replace: true },
      );
      setActiveFile(path);
    },
    [setSearchParams, setActiveFile],
  );

  // The selection also changes through the URL alone (a link, a restored tab, another tab with
  // nothing open), without `setSelectedFile`, and the Explorer would keep highlighting the previous
  // file. So a section that owns `?file=` syncs its selection, none included; one that does not
  // leaves the active file alone. `setSelectedFile` still sets it directly, so the highlight does
  // not wait for the router, which applies the new URL in a transition.
  useEffect(() => {
    if (ownsFileParam) setActiveFile(selectedFile);
  }, [ownsFileParam, selectedFile, setActiveFile]);

  // A file the server does not serve (gone, or outside the workspace) drops the selection. A
  // rejected request or an unparsable body does not: there is no answer to act on. Only a settled
  // read counts: reselecting a file whose last read failed retries it, and the old error must not
  // drop the selection while the retry is in flight.
  const notServed = !!selectedFile && read.data === undefined && read.fetchStatus === "idle" && read.error instanceof ApiError;
  useEffect(() => {
    if (notServed) setSelectedFile(null);
  }, [notServed, setSelectedFile]);

  // Persist last-open file per section so tab links can restore it
  useEffect(() => {
    if (!project || !section) return;
    if (SPECIAL_SECTIONS.has(section)) return;
    if (selectedFile) {
      writeLastSectionFile(project, section, selectedFile);
    } else {
      clearLastSectionFile(project, section);
    }
  }, [project, section, selectedFile]);

  return {
    selectedFile,
    content,
    absolutePath,
    loading,
    setSelectedFile,
  };
}
