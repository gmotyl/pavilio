import { act } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderHookWithQuery, renderWithQuery } from "../../../test-support/queryWrapper";
import { jsonResponse } from "../../../test-utils";
import { refreshFileIndex, useFileIndex, useFileIndexState } from "../useFileIndex";

const ENTRY = { relativePath: "pavilio/qa/stories/pavilio-pr-7.md", modified: 1 };

/** Answers each fetch with the next queued outcome; the last one repeats. */
function queueFetch(outcomes: (() => Promise<Response>)[]) {
  const mock = vi.fn((_url: string, _init?: RequestInit) =>
    (outcomes.length > 1 ? outcomes.shift()! : outcomes[0])(),
  );
  vi.stubGlobal("fetch", mock);
  return mock;
}
const notOk = () => Promise.resolve(new Response("boom", { status: 500 }));
const unavailable = () => Promise.resolve(new Response("starting", { status: 503 }));
const notFound = () => Promise.resolve(new Response("nope", { status: 404 }));
const rejected = () => Promise.reject(new TypeError("Failed to fetch"));
const badJson = () => Promise.resolve(new Response("not json", { status: 200 }));
const ok = () => Promise.resolve(jsonResponse([ENTRY]));

/** Lets the pending fetch, its state updates and the cache's notifications settle. */
const flush = () => act(async () => void (await vi.advanceTimersByTimeAsync(0)));
const advance = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("useFileIndexState", () => {
  it.each([
    ["a non-OK response", notOk],
    ["a rejected fetch", rejected],
    ["a body that is not JSON", badJson],
  ])("%s on the first load reports an error and stays not loaded", async (_, fail) => {
    queueFetch([fail]);
    const { result } = renderHookWithQuery(() => useFileIndexState());
    await flush();
    expect(result.current).toEqual({ files: [], loaded: false, error: true });
  });

  it("retries a failed first load until it succeeds, then clears the error", async () => {
    const fetch = queueFetch([notOk, rejected, ok]);
    const { result } = renderHookWithQuery(() => useFileIndexState());
    await flush();
    expect(fetch).toHaveBeenCalledTimes(1);

    await advance(1_999);
    expect(fetch).toHaveBeenCalledTimes(1);
    await advance(1);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(result.current.error).toBe(true);

    await advance(5_000);
    expect(fetch).toHaveBeenCalledTimes(3);
    // The cache's zero-delay notify timer, queued during that advance, fires only once the fake
    // clock moves on.
    await advance(1);
    expect(result.current.loaded).toBe(true);
    expect(result.current.error).toBe(false);
    expect(result.current.files.map((f) => f.relativePath)).toEqual([ENTRY.relativePath]);

    // Loaded: no more retries.
    await advance(120_000);
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it("file index retries a 503 with growing delay", async () => {
    // 2s, 5s, 10s, then every 30s until the index has loaded once.
    const fetch = queueFetch([unavailable]);
    renderHookWithQuery(() => useFileIndexState());
    await flush();
    for (const [ms, calls] of [
      [2_000, 2],
      [5_000, 3],
      [10_000, 4],
      [30_000, 5],
      [30_000, 6],
    ] as const) {
      await advance(ms - 1);
      expect(fetch).toHaveBeenCalledTimes(calls - 1);
      await advance(1);
      expect(fetch).toHaveBeenCalledTimes(calls);
    }
  });

  it("a 4xx is not retried", async () => {
    const fetch = queueFetch([notFound]);
    const { result } = renderHookWithQuery(() => useFileIndexState());
    await flush();
    await advance(120_000);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(result.current).toEqual({ files: [], loaded: false, error: true });
  });

  it("unmounting stops the pending retry", async () => {
    const fetch = queueFetch([notOk]);
    const { unmount } = renderHookWithQuery(() => useFileIndexState());
    await flush();
    unmount();
    await advance(120_000);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("file index is fetched once for all consumers", async () => {
    // Stand-ins for ProjectView, QuickFinder and FileTree, which all read the projects index.
    const fetch = queueFetch([ok]);
    function ProjectViewLike() {
      return <p>{useFileIndex().length}</p>;
    }
    function QuickFinderLike() {
      return <p>{useFileIndex().length}</p>;
    }
    function FileTreeLike() {
      return <p>{useFileIndexState("projects").files.length}</p>;
    }
    const { container } = renderWithQuery(
      <>
        <ProjectViewLike />
        <QuickFinderLike />
        <FileTreeLike />
      </>,
    );
    await flush();
    expect(fetch.mock.calls.map(([url]) => url)).toEqual(["/api/files/index"]);
    expect(container.textContent).toBe("111");
  });

  it("refreshFileIndex refetches the index", async () => {
    const fetch = queueFetch([ok]);
    // Three consumers mounted: the refresh still asks once.
    const { client, result } = renderHookWithQuery(
      () => [useFileIndexState(), useFileIndex(), useFileIndex()] as const,
    );
    await flush();
    expect(result.current[0].loaded).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(1);

    await act(async () => {
      const done = refreshFileIndex(client);
      await vi.advanceTimersByTimeAsync(0);
      await done;
    });
    expect(fetch).toHaveBeenCalledTimes(2);
    await advance(120_000);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("a non-projects root reads its listing, apart from the index", async () => {
    const fetch = queueFetch([ok]);
    const { result } = renderHookWithQuery(() => [useFileIndex("skills"), useFileIndex()] as const);
    await flush();
    expect(fetch.mock.calls.map(([url]) => url).sort()).toEqual([
      "/api/files/index",
      "/api/files/listing?root=skills",
    ]);
    expect(result.current[0]).toEqual([{ ...ENTRY, project: "pavilio", archived: false, root: "skills" }]);
    expect(result.current[1]).toEqual([{ ...ENTRY, project: "pavilio", archived: false, root: "projects" }]);
  });

  it("useFileIndex still returns just the files", async () => {
    queueFetch([ok]);
    const { result } = renderHookWithQuery(() => useFileIndex());
    await flush();
    expect(result.current).toEqual([{ ...ENTRY, project: "pavilio", archived: false, root: "projects" }]);
  });
});
