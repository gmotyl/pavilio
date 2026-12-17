import { act, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { prsQueries } from "../../../lib/query/keys";
import { renderHookWithQuery, testQueryClient } from "../../../test-support/queryWrapper";
import { stubFetch } from "../../../test-utils";
import { pr } from "../../repos/__tests__/prFixtures";
import { useStoryPr } from "../useStoryPr";

const OPEN = { ...pr({ number: 375, repo: "shop-api", title: "fix: origin" }), state: "open" };

const oneCalls = (fetch: ReturnType<typeof stubFetch>) =>
  fetch.mock.calls.map(([u]) => String(u)).filter((u) => u.startsWith("/api/prs/one"));

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("useStoryPr", () => {
  it("story PR header reuses a fresh PR", async () => {
    const fetch = stubFetch({ "/api/prs/one": OPEN });
    const client = testQueryClient();
    const first = renderHookWithQuery(() => useStoryPr("wingtip", "shop-api", 375), { client });
    await waitFor(() => expect(first.result.current.pr?.title).toBe("fix: origin"));
    first.unmount();

    // Remounted within the 15 s a PR stays fresh: drawn from the cache, no second request.
    const second = renderHookWithQuery(() => useStoryPr("wingtip", "shop-api", 375), { client });
    expect(second.result.current.pr?.title).toBe("fix: origin");
    expect(second.result.current.loading).toBe(false);
    expect(oneCalls(fetch)).toEqual(["/api/prs/one?project=wingtip&repo=shop-api&number=375"]);
  });

  it("refresh sends fresh=1", async () => {
    const fetch = stubFetch({ "/api/prs/one": OPEN });
    const hook = renderHookWithQuery(() => useStoryPr("wingtip", "shop-api", 375));
    await waitFor(() => expect(hook.result.current.pr).not.toBeNull());

    act(() => hook.result.current.refresh());
    await waitFor(() => expect(oneCalls(fetch)).toHaveLength(2));
    expect(oneCalls(fetch)[1]).toBe("/api/prs/one?project=wingtip&repo=shop-api&number=375&fresh=1");
    await waitFor(() => expect(hook.result.current.loading).toBe(false));
    // The fresh answer lands under the PR's one key, where the next mount finds it.
    expect(hook.client.getQueryData(prsQueries.one("wingtip", "shop-api", 375).queryKey)).toEqual(OPEN);

    // The flag is for that one press: a later refetch of the key (a push, a revisit) is not fresh.
    await act(() => hook.client.invalidateQueries({ queryKey: ["prs", "wingtip"] }));
    await waitFor(() => expect(oneCalls(fetch)).toHaveLength(3));
    expect(oneCalls(fetch)[2]).not.toContain("fresh=1");
  });

  it("refresh during the first load still sends fresh=1", async () => {
    let answer: (r: Response) => void = () => {};
    const fetch = stubFetch({
      "/api/prs/one": (url: string) =>
        url.includes("fresh=1")
          ? new Response(JSON.stringify(OPEN), { status: 200 })
          : new Promise<Response>((resolve) => (answer = resolve)),
    });
    const hook = renderHookWithQuery(() => useStoryPr("wingtip", "shop-api", 375));
    expect(oneCalls(fetch)).toHaveLength(1);

    act(() => hook.result.current.refresh());
    await waitFor(() => expect(oneCalls(fetch)).toHaveLength(2));
    expect(oneCalls(fetch)[1]).toContain("fresh=1");
    await waitFor(() => expect(hook.result.current.pr?.title).toBe("fix: origin"));
    answer(new Response("null", { status: 200 }));
  });

  it("changing story aborts the previous PR read", () => {
    const fetch = stubFetch({ "/api/prs/one": () => new Promise<Response>(() => {}) });
    const hook = renderHookWithQuery(({ n }) => useStoryPr("wingtip", "shop-api", n), {
      initialProps: { n: 375 },
    });
    const signalOf = (i: number) => (fetch.mock.calls[i][1] as RequestInit | undefined)?.signal;
    const first = signalOf(0);
    expect(first?.aborted).toBe(false);
    hook.rerender({ n: 376 });
    expect(first?.aborted).toBe(true);
    const second = signalOf(1);
    expect(second?.aborted).toBe(false);
    hook.unmount();
    expect(second?.aborted).toBe(true);
  });
});
