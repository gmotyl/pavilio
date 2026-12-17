import { QueryClient } from "@tanstack/react-query";
import { waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { queryDefaults } from "../../../lib/query/queryClient";
import { renderHookWithQuery } from "../../../test-support/queryWrapper";
import { jsonResponse, stubFetch } from "../../../test-utils";
import { useRepoGrep } from "../useRepoGrep";

const REPO = "/repos/main";
const hit = (path: string) => ({ relativePath: path, project: "", matches: [{ line: 1, text: "x" }] });
const grepCalls = (fetch: ReturnType<typeof stubFetch>) =>
  fetch.mock.calls.filter(([u]) => String(u).includes("/api/git/grep"));
const queryOf = (url: unknown) => new URL(String(url), "http://x").searchParams.get("q");

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("useRepoGrep", () => {
  it("changing the grep query aborts the previous one", async () => {
    // Each request hangs until its signal aborts.
    const fetch = stubFetch({
      "/api/git/grep": (_url: string, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) =>
          init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError"))),
        ),
    });
    const { rerender } = renderHookWithQuery(({ q }) => useRepoGrep(REPO, q, true), {
      initialProps: { q: "first" },
    });
    await waitFor(() => expect(grepCalls(fetch)).toHaveLength(1));
    const firstSignal = grepCalls(fetch)[0][1]?.signal;
    expect(firstSignal?.aborted).toBe(false);

    rerender({ q: "second" });
    await waitFor(() => expect(firstSignal?.aborted).toBe(true));
    await waitFor(() => expect(grepCalls(fetch)).toHaveLength(2));
    expect(queryOf(grepCalls(fetch)[1][0])).toBe("second");
  });

  it("repeated grep is served from cache", async () => {
    const fetch = stubFetch({
      "/api/git/grep": (url: string) => jsonResponse([hit(`${queryOf(url)}.ts`)]),
    });
    // The production defaults: a grep stays fresh for 30 s.
    const client = new QueryClient({ defaultOptions: queryDefaults });
    const { result, rerender } = renderHookWithQuery(({ q }) => useRepoGrep(REPO, q, true), {
      client,
      initialProps: { q: "first" },
    });
    await waitFor(() => expect(result.current.results.map((r) => r.relativePath)).toEqual(["first.ts"]));
    expect(result.current.results[0].project).toBe(REPO);

    rerender({ q: "second" });
    await waitFor(() => expect(result.current.results.map((r) => r.relativePath)).toEqual(["second.ts"]));

    rerender({ q: "first" });
    // Shown at once, without the debounce, and never asked again.
    expect(result.current.results.map((r) => r.relativePath)).toEqual(["first.ts"]);
    expect(result.current.loading).toBe(false);
    await new Promise((r) => setTimeout(r, 400));
    expect(grepCalls(fetch).map(([u]) => queryOf(u))).toEqual(["first", "second"]);
  });

  it("a query under two characters or an inactive search sends nothing", async () => {
    const fetch = stubFetch({ "/api/git/grep": () => jsonResponse([hit("a.ts")]) });
    const { result, rerender } = renderHookWithQuery(({ q, active }) => useRepoGrep(REPO, q, active), {
      initialProps: { q: "a", active: true },
    });
    expect(result.current).toEqual({ results: [], loading: false });
    rerender({ q: "ab", active: false });
    expect(result.current).toEqual({ results: [], loading: false });
    await new Promise((r) => setTimeout(r, 400));
    expect(grepCalls(fetch)).toHaveLength(0);
  });

  it("a failed search finds nothing", async () => {
    // A pattern git refuses (exit 128) comes back as a 500; asking again would refuse it again.
    const fetch = stubFetch({ "/api/git/grep": () => jsonResponse({ error: "bad pattern" }, { status: 500 }) });
    // The production defaults, which retry a 5xx, without the backoff wait.
    const client = new QueryClient({ defaultOptions: { queries: { ...queryDefaults.queries, retryDelay: 0 } } });
    const { result } = renderHookWithQuery(() => useRepoGrep(REPO, "[foo", true), { client });
    await waitFor(() => expect(grepCalls(fetch)).toHaveLength(1));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.results).toEqual([]);
    await new Promise((r) => setTimeout(r, 50));
    expect(grepCalls(fetch)).toHaveLength(1);
  });
});
