import { act, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderHookWithQuery } from "../../../test-support/queryWrapper";
import { useProjectWiki } from "../useProjectWiki";

type Pending = { url: string; resolve: (body: unknown) => void };

/** fetch whose responses the test releases by hand, in any order. */
function deferredFetch() {
  const pending: Pending[] = [];
  const fn = vi.fn(
    (url: string) =>
      new Promise<Response>((resolve) => {
        pending.push({ url, resolve: (body) => resolve(new Response(JSON.stringify(body), { status: 200 })) });
      }),
  );
  return { fn, pending };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("useProjectWiki", () => {
  it("wiki revisit sends no request", async () => {
    const { fn, pending } = deferredFetch();
    vi.stubGlobal("fetch", fn);
    const first = renderHookWithQuery(() => useProjectWiki("alpha"));
    await waitFor(() => expect(pending).toHaveLength(1));
    act(() => pending[0].resolve({ project: "alpha" }));
    await waitFor(() => expect(first.result.current.data).toEqual({ project: "alpha" }));
    first.unmount();

    const again = renderHookWithQuery(() => useProjectWiki("alpha"), { client: first.client });
    // Served from the cache in the first render: no loading state, no second request.
    expect(again.result.current.loading).toBe(false);
    expect(again.result.current.data).toEqual({ project: "alpha" });
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("drops a slower response for the previous project", async () => {
    const { fn, pending } = deferredFetch();
    vi.stubGlobal("fetch", fn);
    const { result, rerender, client } = renderHookWithQuery(({ name }) => useProjectWiki(name), {
      initialProps: { name: "alpha" },
    });
    await waitFor(() => expect(pending).toHaveLength(1));

    rerender({ name: "beta" });
    // The previous project's data never shows under the new project.
    expect(result.current.data).toBeNull();
    await waitFor(() => expect(pending).toHaveLength(2));

    act(() => pending[1].resolve({ project: "beta" }));
    await waitFor(() => expect(result.current.data).toEqual({ project: "beta" }));
    act(() => pending[0].resolve({ project: "alpha" }));
    // The late answer lands in the previous project's cache entry, never under this one.
    await waitFor(() => expect(client.getQueryData(["projects", "alpha", "wiki"])).toEqual({ project: "alpha" }));

    expect(pending[0].url).toBe("/api/projects/alpha/wiki");
    expect(result.current.data).toEqual({ project: "beta" });
    expect(result.current.loading).toBe(false);
  });

  it("clears the previous project's tree when the project changes", async () => {
    const { fn, pending } = deferredFetch();
    vi.stubGlobal("fetch", fn);
    const { result, rerender } = renderHookWithQuery(({ name }) => useProjectWiki(name), {
      initialProps: { name: "alpha" },
    });
    await waitFor(() => expect(pending).toHaveLength(1));
    act(() => pending[0].resolve({ project: "alpha" }));
    await waitFor(() => expect(result.current.data).toEqual({ project: "alpha" }));

    rerender({ name: "beta" });
    expect(result.current.data).toBeNull();
  });
});
