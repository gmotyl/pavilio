import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { useOptimisticMutation } from "../useOptimisticMutation";

const KEY = ["todo", "proj"];

interface Deferred {
  promise: Promise<unknown>;
  resolve: (value?: unknown) => void;
  reject: (err: unknown) => void;
}

function deferred(): Deferred {
  let resolve!: Deferred["resolve"];
  let reject!: Deferred["reject"];
  const promise = new Promise<unknown>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function setup() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  client.setQueryData<string[]>(KEY, ["a"]);
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return { client, wrapper };
}

const append = (old: string[] | undefined, item: string) => [...(old ?? []), item];

describe("useOptimisticMutation", () => {
  it("applies the patch before the mutation resolves", async () => {
    const { client, wrapper } = setup();
    const server = deferred();
    const cancel = vi.spyOn(client, "cancelQueries");
    const { result } = renderHook(
      () =>
        useOptimisticMutation<string[], string>({
          queryKey: KEY,
          mutationFn: () => server.promise,
          patch: append,
        }),
      { wrapper },
    );

    act(() => result.current.mutate("b"));

    await waitFor(() => expect(client.getQueryData(KEY)).toEqual(["a", "b"]));
    expect(cancel).toHaveBeenCalledWith({ queryKey: KEY });
    expect(result.current.isPending).toBe(true);

    await act(async () => server.resolve());
  });

  it("rolls back to the snapshot and calls onError on failure", async () => {
    const { client, wrapper } = setup();
    const server = deferred();
    const onError = vi.fn();
    // Keep the settle-time refetch from repopulating the key, so the cache shows the rollback.
    vi.spyOn(client, "invalidateQueries").mockResolvedValue();
    const { result } = renderHook(
      () =>
        useOptimisticMutation<string[], string>({
          queryKey: KEY,
          mutationFn: () => server.promise,
          patch: append,
          onError,
        }),
      { wrapper },
    );

    act(() => result.current.mutate("b"));
    await waitFor(() => expect(client.getQueryData(KEY)).toEqual(["a", "b"]));

    const boom = new Error("boom");
    await act(async () => server.reject(boom));

    await waitFor(() => expect(onError).toHaveBeenCalledWith(boom, "b"));
    expect(client.getQueryData(KEY)).toEqual(["a"]);
  });

  it("invalidates the key when settled", async () => {
    const { client, wrapper } = setup();
    const invalidate = vi.spyOn(client, "invalidateQueries").mockResolvedValue();
    const { result } = renderHook(
      () =>
        useOptimisticMutation<string[], string>({
          queryKey: KEY,
          mutationFn: async () => undefined,
          patch: append,
        }),
      { wrapper },
    );

    await act(async () => {
      await result.current.mutateAsync("b");
    });

    expect(invalidate).toHaveBeenCalledWith({ queryKey: KEY });
  });
});
