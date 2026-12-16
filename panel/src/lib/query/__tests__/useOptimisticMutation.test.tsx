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

  function threePendingWrites() {
    const { client, wrapper } = setup();
    const invalidate = vi.spyOn(client, "invalidateQueries").mockResolvedValue();
    const servers = [deferred(), deferred(), deferred()];
    const queue = [...servers];
    const { result } = renderHook(
      () =>
        useOptimisticMutation<string[], string>({
          queryKey: KEY,
          mutationFn: () => queue.shift()!.promise,
          patch: append,
        }),
      { wrapper },
    );
    return { client, invalidate, servers, result };
  }

  async function mutateThree({ client, result }: ReturnType<typeof threePendingWrites>) {
    act(() => result.current.mutate("A"));
    act(() => result.current.mutate("B"));
    act(() => result.current.mutate("C"));
    await waitFor(() => expect(client.getQueryData(KEY)).toEqual(["a", "A", "B", "C"]));
  }

  it("the middle of three pending writes fails, then the others settle", async () => {
    const writes = threePendingWrites();
    const { client, invalidate, servers } = writes;
    await mutateThree(writes);
    await act(async () => servers[1].reject(new Error("x")));
    await waitFor(() => expect(client.getQueryData(KEY)).toEqual(["a", "A", "C"]));
    await act(async () => servers[0].resolve());
    expect(client.getQueryData(KEY)).toEqual(["a", "A", "C"]);
    expect(invalidate).not.toHaveBeenCalled();
    await act(async () => servers[2].reject(new Error("y")));
    await waitFor(() => expect(client.getQueryData(KEY)).toEqual(["a", "A"]));
    await waitFor(() => expect(invalidate).toHaveBeenCalledTimes(1));
  });

  it("the first of three succeeds, then the last fails, then the middle fails", async () => {
    const writes = threePendingWrites();
    const { client, invalidate, servers } = writes;
    await mutateThree(writes);
    await act(async () => servers[0].resolve());
    await act(async () => servers[2].reject(new Error("x")));
    await waitFor(() => expect(client.getQueryData(KEY)).toEqual(["a", "A", "B"]));
    await act(async () => servers[1].reject(new Error("y")));
    await waitFor(() => expect(client.getQueryData(KEY)).toEqual(["a", "A"]));
    await waitFor(() => expect(invalidate).toHaveBeenCalledTimes(1));
  });

  it("the first of three fails and the rest succeed", async () => {
    const writes = threePendingWrites();
    const { client, invalidate, servers } = writes;
    await mutateThree(writes);
    await act(async () => servers[0].reject(new Error("x")));
    await waitFor(() => expect(client.getQueryData(KEY)).toEqual(["a", "B", "C"]));
    await act(async () => servers[2].resolve());
    await act(async () => servers[1].resolve());
    expect(client.getQueryData(KEY)).toEqual(["a", "B", "C"]);
    await waitFor(() => expect(invalidate).toHaveBeenCalledTimes(1));
  });

  it("a failed write keeps data that landed from outside before it started", async () => {
    const { client, invalidate, servers, result } = threePendingWrites();
    act(() => result.current.mutate("A"));
    await waitFor(() => expect(client.getQueryData(KEY)).toEqual(["a", "A"]));
    // A refetch lands with the server's view: A already applied there, plus S from elsewhere.
    act(() => client.setQueryData(KEY, ["a", "A", "S"]));
    act(() => result.current.mutate("B"));
    await waitFor(() => expect(client.getQueryData(KEY)).toEqual(["a", "A", "S", "B"]));

    await act(async () => servers[1].reject(new Error("x")));
    await waitFor(() => expect(client.getQueryData(KEY)).toEqual(["a", "A", "S"]));

    await act(async () => servers[0].resolve());
    expect(client.getQueryData(KEY)).toEqual(["a", "A", "S"]);
    await waitFor(() => expect(invalidate).toHaveBeenCalledTimes(1));
  });

  it("a failed write keeps data that landed from outside while it was pending", async () => {
    const { client, servers, result } = threePendingWrites();
    act(() => result.current.mutate("A"));
    act(() => result.current.mutate("B"));
    await waitFor(() => expect(client.getQueryData(KEY)).toEqual(["a", "A", "B"]));
    act(() => client.setQueryData(KEY, ["a", "A", "B", "S"]));

    // The outside view is kept as it is: B cannot be taken back out of data the hook did not write,
    // and the invalidate once the last write settles brings the server's truth.
    await act(async () => servers[1].reject(new Error("x")));
    await new Promise((r) => setTimeout(r, 10));
    expect(client.getQueryData(KEY)).toEqual(["a", "A", "B", "S"]);
    await act(async () => servers[0].resolve());
  });
});
