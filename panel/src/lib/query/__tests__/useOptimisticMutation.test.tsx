import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { queryWrapper } from "../../../test-support/queryWrapper";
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
  const { client, wrapper } = queryWrapper();
  client.setQueryData<string[]>(KEY, ["a"]);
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

  it("rollback clears an optimistic write on an empty cache", async () => {
    const { client, wrapper } = queryWrapper();
    const server = deferred();
    vi.spyOn(client, "invalidateQueries").mockResolvedValue();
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
    await waitFor(() => expect(client.getQueryData(KEY)).toEqual(["b"]));

    await act(async () => server.reject(new Error("boom")));

    await waitFor(() => expect(result.current.isError).toBe(true));
    // Nothing was cached before the patch, so nothing may be cached after the rollback.
    expect(client.getQueryData(KEY)).toBeUndefined();
  });

  it("invalidates only when the last pending mutation on the key settles", async () => {
    const { client, wrapper } = setup();
    const invalidate = vi.spyOn(client, "invalidateQueries").mockResolvedValue();
    const first = deferred();
    const second = deferred();
    const servers = [first, second];
    const { result } = renderHook(
      () =>
        useOptimisticMutation<string[], string>({
          queryKey: KEY,
          mutationFn: () => servers.shift()!.promise,
          patch: append,
        }),
      { wrapper },
    );

    act(() => result.current.mutate("b"));
    act(() => result.current.mutate("c"));
    await waitFor(() => expect(client.getQueryData(KEY)).toEqual(["a", "b", "c"]));

    // The first answer lands while the second write is still out: a refetch now would show the
    // server without "c" until the second answer, so it waits.
    await act(async () => first.resolve());
    expect(invalidate).not.toHaveBeenCalled();

    await act(async () => second.resolve());
    await waitFor(() => expect(invalidate).toHaveBeenCalledTimes(1));
    expect(invalidate).toHaveBeenCalledWith({ queryKey: KEY });
  });

  it("invalidates once when concurrent mutations on the key settle together", async () => {
    const { client, wrapper } = setup();
    const invalidate = vi.spyOn(client, "invalidateQueries").mockResolvedValue();
    const server = deferred();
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
    act(() => result.current.mutate("c"));
    await waitFor(() => expect(client.getQueryData(KEY)).toEqual(["a", "b", "c"]));

    // Both answers land in the same tick: each onSettled runs while the other is still pending.
    await act(async () => server.resolve());
    await waitFor(() => expect(invalidate).toHaveBeenCalled());
    await act(async () => new Promise((r) => setTimeout(r, 0)));
    expect(invalidate).toHaveBeenCalledTimes(1);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: KEY });
  });

  function twoPendingWrites() {
    const { client, wrapper } = setup();
    const invalidate = vi.spyOn(client, "invalidateQueries").mockResolvedValue();
    const first = deferred();
    const second = deferred();
    const servers = [first, second];
    const { result } = renderHook(
      () =>
        useOptimisticMutation<string[], string>({
          queryKey: KEY,
          mutationFn: () => servers.shift()!.promise,
          patch: append,
        }),
      { wrapper },
    );
    return { client, invalidate, first, second, result };
  }

  it("a failed write keeps a later pending write's patch", async () => {
    const { client, invalidate, first, second, result } = twoPendingWrites();
    act(() => result.current.mutate("b"));
    act(() => result.current.mutate("c"));
    await waitFor(() => expect(client.getQueryData(KEY)).toEqual(["a", "b", "c"]));

    await act(async () => first.reject(new Error("boom")));
    // "b" is rolled back; "c" is still in flight, so its patch stays.
    await waitFor(() => expect(client.getQueryData(KEY)).toEqual(["a", "c"]));
    expect(invalidate).not.toHaveBeenCalled();

    await act(async () => second.resolve());
    await waitFor(() => expect(invalidate).toHaveBeenCalledTimes(1));
    expect(client.getQueryData(KEY)).toEqual(["a", "c"]);
  });

  it("a failed later write keeps an earlier pending write's patch", async () => {
    const { client, first, second, result } = twoPendingWrites();
    act(() => result.current.mutate("b"));
    act(() => result.current.mutate("c"));
    await waitFor(() => expect(client.getQueryData(KEY)).toEqual(["a", "b", "c"]));

    await act(async () => second.reject(new Error("boom")));
    await waitFor(() => expect(client.getQueryData(KEY)).toEqual(["a", "b"]));

    // Then the earlier write fails too: nothing of either is left.
    await act(async () => first.reject(new Error("boom")));
    await waitFor(() => expect(client.getQueryData(KEY)).toEqual(["a"]));
  });
});
