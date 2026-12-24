import { act, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { jsonResponse, stubFetch } from "../../../test-utils";
import { renderHookWithQuery as renderHook, testQueryClient } from "../../../test-support/queryWrapper";
import type { PrFilter } from "../../../preferences/declarations";
import { usePrs } from "../usePrs";
import { ME, PRS, pr } from "./prFixtures";

const numbers = (prs: { number: number }[]) => prs.map((p) => p.number);

describe("usePrs", () => {
  it("filter presets and author narrow the list and counts", async () => {
    const fetch = stubFetch({ "/api/prs": { prs: PRS, unavailable: [{ repo: "gone", reason: "unknown-forge" }] } });
    const { result, rerender } = renderHook(({ filter }: { filter: PrFilter }) => usePrs("pavilio", filter), {
      initialProps: { filter: { preset: "mine", author: null, repo: null } },
    });
    await waitFor(() => expect(result.current.all).toHaveLength(6));
    expect(fetch.mock.calls[0][0]).toBe("/api/prs?project=pavilio");
    expect(result.current.unavailable).toEqual([{ repo: "gone", reason: "unknown-forge" }]);
    expect(numbers(result.current.prs)).toEqual([1, 2]);
    expect(result.current.counts).toEqual({ mine: 2, review: 3, all: 6 });
    expect(result.current.reviewRequested).toBe(3);
    expect(result.current.authors).toEqual(["anna", "bob", ME]);

    rerender({ filter: { preset: "review", author: null, repo: null } });
    expect(numbers(result.current.prs)).toEqual([3, 4, 5]);

    rerender({ filter: { preset: "all", author: null, repo: null } });
    expect(numbers(result.current.prs)).toEqual([1, 2, 3, 4, 5, 6]);

    rerender({ filter: { preset: "review", author: "anna", repo: null } });
    expect(numbers(result.current.prs)).toEqual([3, 4]);
    expect(result.current.counts).toEqual({ mine: 0, review: 2, all: 2 });
    // The pill count ignores the author narrowing.
    expect(result.current.reviewRequested).toBe(3);

    rerender({ filter: { preset: "all", author: "bob", repo: null } });
    expect(numbers(result.current.prs)).toEqual([5, 6]);
    expect(result.current.counts).toEqual({ mine: 0, review: 1, all: 2 });
  });

  it("review requested count ignores repo and author", async () => {
    const prs = [
      pr({ number: 1, repo: "shop-web", author: "anna-k", reviewers: [ME] }),
      pr({ number: 2, repo: "shop-api", author: "anna-k", reviewers: [ME] }),
      pr({ number: 3, repo: "shop-api", author: "bob", reviewers: [ME] }),
      pr({ number: 4, repo: "shop-api", author: "bob" }),
    ];
    stubFetch({ "/api/prs": { prs, unavailable: [] } });
    const { result, rerender } = renderHook(({ filter }: { filter: PrFilter }) => usePrs("pavilio", filter), {
      initialProps: { filter: { preset: "review", author: null, repo: null } },
    });
    await waitFor(() => expect(result.current.all).toHaveLength(4));
    expect(result.current.reviewRequested).toBe(3);

    rerender({ filter: { preset: "review", author: null, repo: "shop-api" } });
    expect(numbers(result.current.prs)).toEqual([2, 3]);
    expect(result.current.counts).toEqual({ mine: 0, review: 2, all: 3 });
    expect(result.current.reviewRequested).toBe(3);

    rerender({ filter: { preset: "all", author: "bob", repo: "shop-api" } });
    expect(numbers(result.current.prs)).toEqual([3, 4]);
    expect(result.current.reviewRequested).toBe(3);
  });

  describe("project switch", () => {
    const ALL: PrFilter = { preset: "all", author: null, repo: null };
    const deferred = () => {
      let resolve!: (r: Response) => void;
      const promise = new Promise<Response>((r) => (resolve = r));
      return { promise, resolve };
    };

    it("drops the previous project's PRs until the new project's list arrives", async () => {
      const b = deferred();
      stubFetch({ "project=a": { prs: PRS, unavailable: [] }, "project=b": () => b.promise });
      const { result, rerender } = renderHook(({ project }: { project: string }) => usePrs(project, ALL), {
        initialProps: { project: "a" },
      });
      await waitFor(() => expect(result.current.all).toHaveLength(6));

      rerender({ project: "b" });
      expect(result.current.all).toEqual([]);
      expect(result.current.prs).toEqual([]);
      expect(result.current.loading).toBe(true);

      await act(async () => b.resolve(jsonResponse({ prs: [PRS[5]], unavailable: [] })));
      await waitFor(() => expect(result.current.all).toHaveLength(1));
      expect(numbers(result.current.all)).toEqual([6]);
    });

    it("a failed fetch for the new project shows no stale PRs", async () => {
      stubFetch({ "project=a": { prs: PRS, unavailable: [] }, "project=b": () => new Response("", { status: 500 }) });
      const { result, rerender } = renderHook(({ project }: { project: string }) => usePrs(project, ALL), {
        initialProps: { project: "a" },
      });
      await waitFor(() => expect(result.current.all).toHaveLength(6));
      rerender({ project: "b" });
      await waitFor(() => expect(result.current.error).toBe("HTTP 500"));
      expect(result.current.all).toEqual([]);
    });

    it("ignores a late response for the project left behind", async () => {
      const a = deferred();
      stubFetch({ "project=a": () => a.promise, "project=b": { prs: [PRS[5]], unavailable: [] } });
      const { result, rerender } = renderHook(({ project }: { project: string }) => usePrs(project, ALL), {
        initialProps: { project: "a" },
      });
      rerender({ project: "b" });
      await waitFor(() => expect(result.current.all).toHaveLength(1));
      await act(async () => a.resolve(jsonResponse({ prs: PRS, unavailable: [] })));
      expect(numbers(result.current.all)).toEqual([6]);
    });

    it("reload refetches the current project", async () => {
      let n = 0;
      stubFetch({ "project=a": () => jsonResponse({ prs: PRS.slice(0, ++n), unavailable: [] }) });
      const { result } = renderHook(() => usePrs("a", ALL));
      await waitFor(() => expect(result.current.all).toHaveLength(1));
      act(() => result.current.reload());
      await waitFor(() => expect(result.current.all).toHaveLength(2));
    });
  });

  describe("cache", () => {
    const ALL: PrFilter = { preset: "all", author: null, repo: null };

    it("PR list reused within 15 s", async () => {
      let now = 1_000_000;
      const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
      try {
        const fetch = stubFetch({ "/api/prs": { prs: PRS, unavailable: [] } });
        const client = testQueryClient();
        const first = renderHook(() => usePrs("a", ALL), { client });
        await waitFor(() => expect(first.result.current.all).toHaveLength(6));
        first.unmount();

        // Revisited 10 s later: the cached list at once, and no request, not even on revalidate.
        now += 10_000;
        const again = renderHook(() => usePrs("a", ALL), { client });
        expect(again.result.current.all).toHaveLength(6);
        act(() => again.result.current.revalidate());
        await act(async () => new Promise((r) => setTimeout(r, 20)));
        expect(fetch).toHaveBeenCalledTimes(1);
        again.unmount();

        // Past 15 s: the cached list still shows at once while it refreshes in the background.
        now += 10_000;
        const later = renderHook(() => usePrs("a", ALL), { client });
        expect(later.result.current.all).toHaveLength(6);
        expect(later.result.current.loaded).toBe(true);
        await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
      } finally {
        clock.mockRestore();
      }
    });
  });

  describe("per-PR viewer", () => {
    const GL = "grzegorz.motyl";
    const load = async (prs: ReturnType<typeof pr>[], preset: PrFilter["preset"]) => {
      stubFetch({ "/api/prs": { prs, unavailable: [] } });
      const hook = renderHook(() => usePrs("pavilio", { preset, author: null, repo: null }));
      await waitFor(() => expect(hook.result.current.all).toHaveLength(prs.length));
      return hook.result.current;
    };

    it("Mine matches a GitLab PR authored by its viewer", async () => {
      const gl = pr({ number: 1, forge: "gitlab", author: GL, viewer: GL });
      const s = await load([gl, pr({ number: 2, author: "anna" })], "mine");
      expect(numbers(s.prs)).toEqual([1]);
      expect(s.counts.mine).toBe(1);
    });

    it("Review requested matches the PR's own viewer", async () => {
      const gl = pr({ number: 1, forge: "gitlab", author: "anna", viewer: GL, reviewers: [GL] });
      // The gh login is a pending reviewer here, but this PR's viewer is someone else.
      const other = pr({ number: 2, forge: "gitlab", author: "anna", viewer: GL, reviewers: [ME] });
      const s = await load([gl, other], "review");
      expect(numbers(s.prs)).toEqual([1]);
      expect(s.counts.review).toBe(1);
      expect(s.reviewRequested).toBe(1);
    });

    it("empty viewer never matches a preset", async () => {
      const s = await load([pr({ number: 1, author: "", viewer: "", reviewers: [""] }), pr({ number: 2, author: ME, viewer: "" })], "mine");
      expect(s.counts).toEqual({ mine: 0, review: 0, all: 2 });
      expect(s.reviewRequested).toBe(0);
    });

    it("identityUnknown lists the forges with an empty viewer", async () => {
      const s = await load([pr({ number: 1 }), pr({ number: 2, forge: "gitlab", viewer: "" })], "all");
      expect(s.identityUnknown).toEqual(["gitlab"]);
    });
  });
});
