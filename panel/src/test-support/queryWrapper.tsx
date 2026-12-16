import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { queryDefaults } from "../lib/query/queryClient";

/**
 * A fresh query cache for one test, with the production client's defaults except that nothing is
 * retried, so a failed read or write shows at once instead of after the backoff, and nothing stays
 * fresh: every mount refetches, as a revisit does in production once the 30 s have passed. Tests
 * of a revisit (e.g. a project switch away and back) rely on that refetch.
 */
export function testQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: { ...queryDefaults.queries, retry: false, staleTime: 0 },
      mutations: { ...queryDefaults.mutations, retry: false },
    },
  });
}

/**
 * A `wrapper` for `render`/`renderHook` that provides `client` (a fresh one by default). The
 * client is returned too, so a test can seed or read the cache it renders against.
 */
export function queryWrapper(client: QueryClient = testQueryClient()) {
  function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  }
  return { client, wrapper: Wrapper };
}
