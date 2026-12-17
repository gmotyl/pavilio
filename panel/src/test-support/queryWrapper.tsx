import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  type RenderHookOptions,
  type RenderOptions,
  render,
  renderHook,
} from "@testing-library/react";
import type { JSXElementConstructor, ReactElement, ReactNode } from "react";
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

type Wrapper = JSXElementConstructor<{ children: ReactNode }>;

/** Options of the render helpers: RTL's own, plus an optional `client` to render against. */
type WithClient<O> = O & { client?: QueryClient };

/** Wrap `inner` (a caller's own `wrapper`, if any) in a provider of `client`. */
function composeWrapper(client: QueryClient, inner?: Wrapper) {
  const Provider = queryWrapper(client).wrapper;
  if (!inner) return Provider;
  const Inner = inner;
  function Composed({ children }: { children: ReactNode }) {
    return (
      <Provider>
        <Inner>{children}</Inner>
      </Provider>
    );
  }
  return Composed;
}

/**
 * `render` under a query provider. Each call gets a fresh `testQueryClient()` unless `opts.client`
 * is given (e.g. to remount against the same cache); a caller's `wrapper` is nested inside the
 * provider. The client is returned alongside RTL's result.
 */
export function renderWithQuery(
  ui: ReactElement,
  { client = testQueryClient(), wrapper, ...opts }: WithClient<RenderOptions> = {},
) {
  return { client, ...render(ui, { ...opts, wrapper: composeWrapper(client, wrapper) }) };
}

/** `renderHook` under a query provider; same client and `wrapper` rules as `renderWithQuery`. */
export function renderHookWithQuery<Result, Props>(
  hook: (initialProps: Props) => Result,
  {
    client = testQueryClient(),
    wrapper,
    ...opts
  }: WithClient<RenderHookOptions<Props>> = {} as WithClient<RenderHookOptions<Props>>,
) {
  return {
    client,
    ...renderHook(hook, { ...opts, wrapper: composeWrapper(client, wrapper) }),
  };
}
