import { QueryClient, type DefaultOptions } from "@tanstack/react-query";
import { ShapeError, isClientError } from "../api/client";

/**
 * Retry a failed read at most twice, and never on a 4xx (every retry of a Todoist-backed read
 * spends the sync rate limit, 100 full syncs per 15 minutes) or on a malformed answer, which
 * asking again does not fix.
 */
function retry(failureCount: number, error: unknown): boolean {
  if (isClientError(error) || error instanceof ShapeError) return false;
  return failureCount < 2;
}

/**
 * The panel's one query cache. It runs against a local server that pushes changes over the
 * websocket, so reads are not refetched on window focus and stay fresh for 30 s; a feature that
 * needs fresher data invalidates its key when the push arrives. Mutations are not retried: a
 * write repeated blindly may apply twice.
 */
export const queryDefaults = {
  queries: {
    staleTime: 30_000,
    refetchOnWindowFocus: false,
    retry,
  },
  mutations: { retry: false },
} satisfies DefaultOptions;

export const queryClient = new QueryClient({ defaultOptions: queryDefaults });
