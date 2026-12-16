import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";

/**
 * A fresh query cache for one test: nothing is retried, so a failed read or write shows at once
 * instead of after the production client's backoff.
 */
export function testQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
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
