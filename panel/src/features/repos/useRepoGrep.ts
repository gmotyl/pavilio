import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { gitQueries } from "../../lib/query/keys";
import type { GrepResult } from "../search/grep";

const DEBOUNCE_MS = 250;
const MIN_QUERY = 2;
const NONE: GrepResult[] = [];

/**
 * Debounced whole-tree grep of `repo`; idle (empty) while inactive or under two characters.
 * The read is keyed by the query as typed, so a keystroke leaves the previous query without an
 * observer (which aborts its request) and a newer query never exposes older hits; the request is
 * sent only once the query has held still for the debounce. A query answered within the last
 * 30 s shows at once from the cache. A failed search finds nothing.
 */
export function useRepoGrep(repo: string | null, query: string, active: boolean) {
  const idle = !active || !repo || query.length < MIN_QUERY;
  const key = `${repo}\0${query}`;
  const [settled, setSettled] = useState<string | null>(null);

  useEffect(() => {
    if (idle) return;
    const timer = setTimeout(() => setSettled(key), DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [idle, key]);

  const grep = useQuery({ ...gitQueries.grep(repo ?? "", query), enabled: !idle && settled === key });
  if (idle) return { results: NONE, loading: false };
  return { results: grep.data ?? NONE, loading: grep.data === undefined && !grep.isError };
}
