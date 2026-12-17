import { describe, it, expect, beforeEach, vi } from "vitest";
import { waitFor, act } from "@testing-library/react";
import type { QueryClient } from "@tanstack/react-query";
import { renderHookWithQuery, testQueryClient } from "../../../test-support/queryWrapper";
import { gitQueries } from "../../../lib/query/keys";
import { useBranches } from "../useBranches";

/** The cache every hook of a test renders against, fresh per test. */
let client: QueryClient;

/** `renderHook` against the test's cache, so a remount shares it. */
const renderHook: typeof renderHookWithQuery = (hook, opts = {} as never) => renderHookWithQuery(hook, { client, ...opts });

/** What the realtime bridge does on a `git-change` frame: every git read goes stale and refetches. */
const gitChange = () => act(() => void client.invalidateQueries({ queryKey: ["git"] }));

interface Listing {
  current: string | null;
  local: string[];
  remote: { ref: string; remote: string; name: string }[];
}

const listing = (current: string, local: string[], remote: string[] = []): Listing => ({
  current,
  local,
  remote: remote.map((ref) => {
    const [r, ...rest] = ref.split("/");
    return { ref, remote: r, name: rest.join("/") };
  }),
});

/**
 * Fetch stub keyed by repo: `lists[repo]` is what `/api/git/branches` answers,
 * `fetchAnswer` what `/api/git/fetch` answers. Every call is recorded.
 */
function stubServer(lists: Record<string, Listing>) {
  const state = {
    lists,
    fetchAnswer: { status: 200, body: { ok: true, fetchedAt: 1 } as unknown },
    gates: {} as Record<string, Promise<void> | undefined>,
    fetchGates: {} as Record<string, Promise<void> | undefined>,
  };
  const calls: Call[] = [];
  const mock = vi.fn(async (input: string, init?: RequestInit) => {
    calls.push({ url: input, init });
    if (input.startsWith("/api/git/branches")) {
      const repo = new URL(input, "http://x").searchParams.get("repo") ?? "";
      // The answer is what the server held when asked, released by the gate.
      const body = state.lists[repo];
      await state.gates[repo];
      return { ok: !!body, status: body ? 200 : 404, json: async () => body ?? {} } as Response;
    }
    if (input === "/api/git/fetch") {
      const { status, body } = state.fetchAnswer;
      await state.fetchGates[JSON.parse(String(init?.body)).repo];
      return { ok: status < 300, status, json: async () => body } as Response;
    }
    return { ok: false, status: 404, json: async () => ({}) } as Response;
  });
  vi.stubGlobal("fetch", mock);
  return { state, calls };
}

type Call = { url: string; init?: RequestInit };
const branchCalls = (calls: Call[]) => calls.filter((c) => c.url.startsWith("/api/git/branches"));
const fetchCalls = (calls: Call[]) => calls.filter((c) => c.url === "/api/git/fetch");

describe("useBranches", () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
    client = testQueryClient();
  });

  it("useBranches lists local and remote for the root", async () => {
    const { calls } = stubServer({ "/r/list": listing("main", ["main", "dev"], ["origin/main", "origin/x"]) });
    const { result } = renderHook(() => useBranches("/r/list"));
    await waitFor(() => expect(result.current.local).toEqual(["main", "dev"]));
    expect(result.current.current).toBe("main");
    expect(result.current.remote).toEqual([
      { ref: "origin/main", remote: "origin", name: "main" },
      { ref: "origin/x", remote: "origin", name: "x" },
    ]);
    expect(result.current.fetchedAt).toBeNull();
    expect(branchCalls(calls)[0].url).toBe(`/api/git/branches?repo=${encodeURIComponent("/r/list")}`);
  });

  it("useBranches re-lists on git-change", async () => {
    const { state } = stubServer({ "/r/ws": listing("main", ["main"]) });
    const { result } = renderHook(() => useBranches("/r/ws"));
    await waitFor(() => expect(result.current.local).toEqual(["main"]));

    state.lists["/r/ws"] = listing("feat", ["main", "feat"]);
    gitChange();

    await waitFor(() => expect(result.current.local).toEqual(["main", "feat"]));
    expect(result.current.current).toBe("feat");
  });

  it("useBranches fetch sets fetchedAt and re-lists", async () => {
    const { state, calls } = stubServer({ "/r/fetch": listing("main", ["main"]) });
    const { result } = renderHook(() => useBranches("/r/fetch"));
    await waitFor(() => expect(result.current.local).toEqual(["main"]));

    state.lists["/r/fetch"] = listing("main", ["main"], ["origin/new"]);
    let release!: () => void;
    state.fetchGates["/r/fetch"] = new Promise<void>((r) => (release = r));
    let done!: Promise<void>;
    act(() => {
      done = result.current.fetch();
    });
    await waitFor(() => expect(result.current.fetching).toBe(true));
    await act(async () => {
      release();
      await done;
    });

    await waitFor(() => expect(result.current.fetching).toBe(false));
    expect(result.current.fetchedAt).toEqual(expect.any(Number));
    expect(result.current.fetchError).toBe("");
    expect(result.current.remote.map((r) => r.ref)).toEqual(["origin/new"]);
    expect(JSON.parse(String(fetchCalls(calls)[0].init?.body))).toEqual({ repo: "/r/fetch" });
  });

  it("useBranches fetch failure keeps lists and sets fetchError", async () => {
    const { state } = stubServer({ "/r/fail": listing("main", ["main"], ["origin/main"]) });
    const { result } = renderHook(() => useBranches("/r/fail"));
    await waitFor(() => expect(result.current.local).toEqual(["main"]));

    state.fetchAnswer = { status: 502, body: { error: "Could not resolve host" } };
    await act(() => result.current.fetch());

    await waitFor(() => expect(result.current.fetchError).toBe("Could not resolve host"));
    expect(result.current.fetching).toBe(false);
    expect(result.current.fetchedAt).toBeNull();
    expect(result.current.local).toEqual(["main"]);
    expect(result.current.remote.map((r) => r.ref)).toEqual(["origin/main"]);
  });

  it("useBranches skips a fetch within ifStaleMs", async () => {
    const { calls } = stubServer({ "/r/stale": listing("main", ["main"]) });
    const { result, unmount } = renderHook(() => useBranches("/r/stale"));
    await waitFor(() => expect(result.current.local).toEqual(["main"]));

    await act(() => result.current.fetch());
    expect(fetchCalls(calls)).toHaveLength(1);
    await act(() => result.current.fetch({ ifStaleMs: 30_000 }));
    expect(fetchCalls(calls)).toHaveLength(1);

    // A remount of the same root shares the last-fetch time.
    unmount();
    const again = renderHook(() => useBranches("/r/stale"));
    await waitFor(() => expect(again.result.current.fetchedAt).toEqual(expect.any(Number)));
    await act(() => again.result.current.fetch({ ifStaleMs: 30_000 }));
    expect(fetchCalls(calls)).toHaveLength(1);

    // Another root has no fetch on record, so it is stale.
    const other = renderHook(() => useBranches("/r/stale-other"));
    await act(() => other.result.current.fetch({ ifStaleMs: 30_000 }));
    expect(fetchCalls(calls)).toHaveLength(2);
  });

  it("useBranches does not leak a previous root's state", async () => {
    const { state } = stubServer({
      "/r/a": listing("a-main", ["a-main"], ["origin/a"]),
      "/r/b": listing("b-main", ["b-main"]),
    });
    const { result, rerender } = renderHook(({ root }) => useBranches(root), {
      initialProps: { root: "/r/a" as string | null },
    });
    await waitFor(() => expect(result.current.local).toEqual(["a-main"]));
    await act(() => result.current.fetch());
    await waitFor(() => expect(result.current.fetchedAt).toEqual(expect.any(Number)));

    // Hold b's listing so the in-between render is observable.
    let release!: () => void;
    state.gates["/r/b"] = new Promise<void>((r) => (release = r));
    rerender({ root: "/r/b" });
    expect(result.current.local).toEqual([]);
    expect(result.current.remote).toEqual([]);
    expect(result.current.current).toBeNull();
    expect(result.current.fetchedAt).toBeNull();

    // A slow answer for a left root never lands on the new one.
    let releaseA!: () => void;
    state.gates["/r/a"] = new Promise<void>((r) => (releaseA = r));
    rerender({ root: "/r/a" });
    rerender({ root: "/r/b" });
    await act(async () => release());
    await waitFor(() => expect(result.current.local).toEqual(["b-main"]));
    await act(async () => releaseA());
    expect(result.current.local).toEqual(["b-main"]);
    expect(result.current.current).toBe("b-main");
  });
  it("a fetch for a left root does not starve the new root's listing", async () => {
    const { state } = stubServer({
      "/r/sa": listing("a-main", ["a-main"]),
      "/r/sb": listing("b-main", ["b-main"]),
    });
    const { result, rerender } = renderHook(({ root }) => useBranches(root), {
      initialProps: { root: "/r/sa" as string | null },
    });
    await waitFor(() => expect(result.current.local).toEqual(["a-main"]));

    let releaseFetch!: () => void;
    state.fetchGates["/r/sa"] = new Promise<void>((r) => (releaseFetch = r));
    let done!: Promise<void>;
    act(() => {
      done = result.current.fetch();
    });

    let releaseB!: () => void;
    state.gates["/r/sb"] = new Promise<void>((r) => (releaseB = r));
    rerender({ root: "/r/sb" });

    // A's fetch lands while B's listing is still in flight.
    await act(async () => {
      releaseFetch();
      await done;
    });
    await act(async () => releaseB());
    await waitFor(() => expect(result.current.local).toEqual(["b-main"]));
    expect(result.current.current).toBe("b-main");
  });

  it("a fetch for a left root does not end the new root's fetching", async () => {
    const { state } = stubServer({
      "/r/fa": listing("a-main", ["a-main"]),
      "/r/fb": listing("b-main", ["b-main"]),
    });
    const { result, rerender } = renderHook(({ root }) => useBranches(root), {
      initialProps: { root: "/r/fa" as string | null },
    });
    await waitFor(() => expect(result.current.local).toEqual(["a-main"]));

    let releaseA!: () => void;
    state.fetchGates["/r/fa"] = new Promise<void>((r) => (releaseA = r));
    let doneA!: Promise<void>;
    act(() => {
      doneA = result.current.fetch();
    });

    rerender({ root: "/r/fb" });
    await waitFor(() => expect(result.current.local).toEqual(["b-main"]));
    let releaseB!: () => void;
    state.fetchGates["/r/fb"] = new Promise<void>((r) => (releaseB = r));
    let doneB!: Promise<void>;
    act(() => {
      doneB = result.current.fetch();
    });
    await waitFor(() => expect(result.current.fetching).toBe(true));

    await act(async () => {
      releaseA();
      await doneA;
    });
    expect(result.current.fetching).toBe(true);

    await act(async () => {
      releaseB();
      await doneB;
    });
    await waitFor(() => expect(result.current.fetching).toBe(false));
  });

  it("a failed fetch for a left root neither ends nor errors the new root's fetch", async () => {
    const { state } = stubServer({
      "/r/ea": listing("a-main", ["a-main"]),
      "/r/eb": listing("b-main", ["b-main"]),
    });
    const { result, rerender } = renderHook(({ root }) => useBranches(root), {
      initialProps: { root: "/r/ea" as string | null },
    });
    await waitFor(() => expect(result.current.local).toEqual(["a-main"]));

    // A's fetch will fail; its answer is taken when asked, released by the gate.
    state.fetchAnswer = { status: 502, body: { error: "could not read from remote" } };
    let releaseA!: () => void;
    state.fetchGates["/r/ea"] = new Promise<void>((r) => (releaseA = r));
    let doneA!: Promise<void>;
    act(() => {
      doneA = result.current.fetch();
    });

    rerender({ root: "/r/eb" });
    await waitFor(() => expect(result.current.local).toEqual(["b-main"]));
    state.fetchAnswer = { status: 200, body: { ok: true } };
    let releaseB!: () => void;
    state.fetchGates["/r/eb"] = new Promise<void>((r) => (releaseB = r));
    let doneB!: Promise<void>;
    act(() => {
      doneB = result.current.fetch();
    });
    await waitFor(() => expect(result.current.fetching).toBe(true));

    await act(async () => {
      releaseA();
      await doneA;
    });
    expect(result.current.fetching).toBe(true);
    expect(result.current.fetchError).toBe("");

    await act(async () => {
      releaseB();
      await doneB;
    });
    await waitFor(() => expect(result.current.fetching).toBe(false));
    expect(result.current.fetchError).toBe("");
  });

  it("an older listing answer for the same root is ignored", async () => {
    const { state } = stubServer({ "/r/seq": listing("main", ["main"]) });
    const { result } = renderHook(() => useBranches("/r/seq"));
    await waitFor(() => expect(result.current.local).toEqual(["main"]));

    let releaseOld!: () => void;
    state.lists["/r/seq"] = listing("old", ["old"]);
    state.gates["/r/seq"] = new Promise<void>((r) => (releaseOld = r));
    gitChange();

    let releaseNew!: () => void;
    state.lists["/r/seq"] = listing("new", ["new"]);
    state.gates["/r/seq"] = new Promise<void>((r) => (releaseNew = r));
    gitChange();

    await act(async () => releaseNew());
    await waitFor(() => expect(result.current.local).toEqual(["new"]));
    await act(async () => releaseOld());
    expect(result.current.local).toEqual(["new"]);
    expect(result.current.current).toBe("new");
  });
  it("a failed newer listing keeps the last good one, never the older answer", async () => {
    const { state } = stubServer({ "/r/fail": listing("main", ["main"]) });
    const { result } = renderHook(() => useBranches("/r/fail"));
    await waitFor(() => expect(result.current.local).toEqual(["main"]));

    let releaseOld!: () => void;
    state.lists["/r/fail"] = listing("old", ["old"]);
    state.gates["/r/fail"] = new Promise<void>((r) => (releaseOld = r));
    gitChange();

    let releaseNew!: () => void;
    delete state.lists["/r/fail"];
    state.gates["/r/fail"] = new Promise<void>((r) => (releaseNew = r));
    gitChange();

    await act(async () => releaseNew());
    await waitFor(() => expect(client.getQueryState(["git", "/r/fail", "branches"])?.status).toBe("error"));
    await act(async () => releaseOld());
    expect(result.current.local).toEqual(["main"]);
    expect(result.current.current).toBe("main");
  });
  it("a listing issued before a successful fetch can't land after it", async () => {
    const { state } = stubServer({ "/r/pre": listing("main", ["main"]) });
    const { result } = renderHook(() => useBranches("/r/pre"));
    await waitFor(() => expect(result.current.local).toEqual(["main"]));

    // A pre-fetch listing goes out and stalls.
    let releaseOld!: () => void;
    state.lists["/r/pre"] = listing("stale", ["stale"]);
    state.gates["/r/pre"] = new Promise<void>((r) => (releaseOld = r));
    gitChange();

    // The fetch succeeds, but its own re-list fails.
    delete state.lists["/r/pre"];
    state.gates["/r/pre"] = undefined;
    await act(async () => {
      await result.current.fetch();
    });

    await act(async () => releaseOld());
    expect(result.current.local).toEqual(["main"]);
    expect(result.current.current).toBe("main");
  });
  it("a listing started during the fetch never overwrites the post-fetch re-list", async () => {
    const { state } = stubServer({ "/r/mid": listing("main", ["main"]) });
    const { result } = renderHook(() => useBranches("/r/mid"));
    await waitFor(() => expect(result.current.local).toEqual(["main"]));

    // The fetch goes out and stalls.
    let releaseFetch!: () => void;
    state.fetchGates["/r/mid"] = new Promise<void>((r) => (releaseFetch = r));
    let fetching!: Promise<void>;
    act(() => {
      fetching = result.current.fetch();
    });

    // A git-change mid-fetch starts a listing that stalls.
    let releaseMid!: () => void;
    state.lists["/r/mid"] = listing("mid", ["mid"]);
    state.gates["/r/mid"] = new Promise<void>((r) => (releaseMid = r));
    gitChange();

    // The fetch answers and its own re-list reads the fetched refs.
    state.lists["/r/mid"] = listing("fresh", ["fresh"]);
    state.gates["/r/mid"] = undefined;
    await act(async () => {
      releaseFetch();
      await fetching;
    });
    await waitFor(() => expect(result.current.local).toEqual(["fresh"]));

    await act(async () => releaseMid());
    expect(result.current.local).toEqual(["fresh"]);
    expect(result.current.current).toBe("fresh");
  });

  it("a null root registers nothing on the workspace key", () => {
    stubServer({});
    renderHook(() => useBranches(null));
    expect(client.getQueryCache().findAll({ queryKey: ["git", ""] })).toEqual([]);
  });

  it("a fetch re-lists only the branches of its root", async () => {
    stubServer({ "/r/narrow": listing("main", ["main"]) });
    const { result } = renderHook(() => useBranches("/r/narrow"));
    await waitFor(() => expect(result.current.local).toEqual(["main"]));
    // Another read of the same checkout, already in the cache (the Code tab's file tree).
    client.setQueryData(gitQueries.workTree("/r/narrow").queryKey, []);

    await act(() => result.current.fetch());

    expect(client.getQueryState(gitQueries.workTree("/r/narrow").queryKey)?.isInvalidated).toBe(false);
    expect(client.getQueryState(gitQueries.branches("/r/narrow").queryKey)?.isInvalidated).toBe(false);
  });
});
