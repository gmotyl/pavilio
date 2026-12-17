import { QueryClient } from "@tanstack/react-query";
import { act, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { gitQueries } from "../../../lib/query/keys";
import { queryDefaults } from "../../../lib/query/queryClient";
import { jsonResponse, stubFetch } from "../../../test-utils";
import { renderHookWithQuery, testQueryClient } from "../../../test-support/queryWrapper";
import { useGitChanges } from "../useGitChanges";
import { useGitLog } from "../useGitHistory";

const A = "/r/a";
const B = "/r/b";

/** The git reads a checkout's Changes panel and History rail send. */
const READS = ["/api/git/status", "/api/git/branch?", "/api/git/branches", "/api/git/suggest-message", "/api/git/log"];

/** A git server answering every read for any repo; `files[repo]` is what status reports. */
function gitServer(files: Record<string, { status: string; path: string }[]> = {}) {
  return stubFetch({}, (url: string) => {
    const u = new URL(url, "http://x");
    const repo = u.searchParams.get("repo") ?? "";
    switch (u.pathname) {
      case "/api/git/status":
        return jsonResponse(files[repo] ?? []);
      case "/api/git/branch":
        return jsonResponse({ branch: "main" });
      case "/api/git/branches":
        return jsonResponse({ current: "main", branches: ["main"], local: ["main"], remote: [] });
      case "/api/git/suggest-message":
        return jsonResponse({ suggestion: "" });
      case "/api/git/log":
        return jsonResponse([]);
      case "/api/git/commit":
        return jsonResponse({ ok: true });
      default:
        return jsonResponse(null, { status: 404 });
    }
  });
}

type Fetch = ReturnType<typeof gitServer>;

/** The git reads sent for `repo` since the mock was last cleared. */
const readsOf = (fetch: Fetch, repo: string) =>
  fetch.mock.calls
    .map(([u]) => String(u))
    .filter((u) => READS.some((r) => u.startsWith(r)) && new URL(u, "http://x").searchParams.get("repo") === repo);

/** A cache with the app's freshness (30 s), without retries. */
const timedClient = () =>
  new QueryClient({ defaultOptions: { queries: { ...queryDefaults.queries, retry: false }, mutations: { retry: false } } });

/** A Changes panel and a History rail on one checkout, as the Code tab mounts them. */
const useCheckout = (repo: string) => ({ changes: useGitChanges(repo), log: useGitLog(repo) });

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("useGitChanges on the query cache", () => {
  it("commit invalidates only its repo's git reads", async () => {
    const fetch = gitServer({ [A]: [{ status: "M", path: "x.ts" }] });
    const client = testQueryClient();
    const a = renderHookWithQuery(() => useCheckout(A), { client });
    const b = renderHookWithQuery(() => useCheckout(B), { client });
    await waitFor(() => expect(a.result.current.changes.files).toHaveLength(1));
    await waitFor(() => expect(b.result.current.log.status).toBe("ready"));
    await waitFor(() => expect(a.result.current.log.status).toBe("ready"));

    fetch.mockClear();
    act(() => a.result.current.changes.setCommitMsg("feat: x"));
    let landed = false;
    await act(async () => {
      landed = await a.result.current.changes.commit();
    });

    expect(landed).toBe(true);
    const sentA = readsOf(fetch, A);
    for (const read of READS) expect(sentA.some((u) => u.startsWith(read)), read).toBe(true);
    expect(readsOf(fetch, B)).toEqual([]);
  });

  it("git reads are reused within 30 s", async () => {
    const fetch = gitServer({ [A]: [{ status: "M", path: "x.ts" }] });
    const client = timedClient();
    const first = renderHookWithQuery(() => useCheckout(A), { client });
    await waitFor(() => expect(first.result.current.changes.files).toHaveLength(1));
    await waitFor(() => expect(first.result.current.log.status).toBe("ready"));
    first.unmount();

    // The Code tab is left and revisited at once: everything shows from the cache.
    fetch.mockClear();
    const again = renderHookWithQuery(() => useCheckout(A), { client });
    expect(again.result.current.changes.files).toEqual([{ status: "M", path: "x.ts" }]);
    expect(again.result.current.changes.branch).toBe("main");
    expect(again.result.current.log.status).toBe("ready");
    await act(async () => {});
    expect(readsOf(fetch, A)).toEqual([]);
  });

  it("stale git reads show cached data while refetching", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const files: Record<string, { status: string; path: string }[]> = { [A]: [{ status: "M", path: "x.ts" }] };
    const fetch = gitServer(files);
    const client = timedClient();
    const first = renderHookWithQuery(() => useCheckout(A), { client });
    await waitFor(() => expect(first.result.current.changes.files).toHaveLength(1));
    first.unmount();

    // An agent commits in a terminal (no git-change) and the user comes back 31 s later.
    vi.setSystemTime(Date.now() + 31_000);
    files[A] = [];
    fetch.mockClear();
    const again = renderHookWithQuery(() => useCheckout(A), { client });

    expect(again.result.current.changes.files).toEqual([{ status: "M", path: "x.ts" }]);
    await waitFor(() => expect(again.result.current.changes.files).toEqual([]));
    expect(readsOf(fetch, A).some((u) => u.startsWith("/api/git/status"))).toBe(true);
  });

  it("a malformed 200 is not retried; a 5xx is, per the client default", async () => {
    // The app's retry policy, without the backoff wait.
    const client = new QueryClient({ defaultOptions: { queries: { ...queryDefaults.queries, retryDelay: 0 } } });
    let answer: () => Response = () => jsonResponse({ unexpected: true });
    const fetch = stubFetch({}, () => answer());
    const statusCalls = () => fetch.mock.calls.filter(([u]) => String(u).startsWith("/api/git/status")).length;
    const branchCalls = () => fetch.mock.calls.filter(([u]) => String(u).startsWith("/api/git/branch?")).length;
    const suggestCalls = () => fetch.mock.calls.filter(([u]) => String(u).startsWith("/api/git/suggest-message")).length;

    await expect(client.fetchQuery(gitQueries.status(A))).rejects.toThrow(/Unexpected/);
    await expect(client.fetchQuery(gitQueries.branch(A))).rejects.toThrow(/Unexpected/);
    await expect(client.fetchQuery(gitQueries.suggestMessage(A))).rejects.toThrow(/Unexpected/);
    expect([statusCalls(), branchCalls(), suggestCalls()]).toEqual([1, 1, 1]);

    fetch.mockClear();
    answer = () => jsonResponse({ error: "boom" }, { status: 500 });
    await expect(client.fetchQuery(gitQueries.status(B))).rejects.toThrow();
    expect(statusCalls()).toBe(3);
  });
});
