import { describe, it, expect } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import { waitFor } from "@testing-library/react";
import { stubFetch } from "../../../test-utils";
import { renderHookWithQuery } from "../../../test-support/queryWrapper";
import { queryDefaults } from "../../../lib/query/queryClient";
import { useProjectDetail } from "../useProjectDetail";

/** The production retry policy, without the backoff wait. */
const retryingClient = () =>
  new QueryClient({ defaultOptions: { queries: { ...queryDefaults.queries, retryDelay: 0 } } });

const detailCalls = (fetch: ReturnType<typeof stubFetch>, name: string) =>
  fetch.mock.calls.filter(([u]) => String(u) === `/api/projects/${name}`).length;

const detailOf = (name: string) => ({
  name,
  path: `/p/projects/archived/${name}`,
  repos: [],
  archived: true,
  archivedAt: "2026-09-02T10:00:00",
});

describe("useProjectDetail", () => {
  it("useProjectDetail does not retry a 404", async () => {
    const fetch = stubFetch({ "/api/projects/gone": () => new Response("{}", { status: 404 }) }, []);
    const { result } = renderHookWithQuery(() => useProjectDetail("gone", false), {
      client: retryingClient(),
    });
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current).toMatchObject({ detail: null, loading: false, failed: false });
    await new Promise((r) => setTimeout(r, 20));
    expect(detailCalls(fetch, "gone")).toBe(1);
  });

  it("retries a 5xx per the client default, then reports the failure", async () => {
    const fetch = stubFetch({ "/api/projects/old": () => new Response("{}", { status: 503 }) }, []);
    const { result } = renderHookWithQuery(() => useProjectDetail("old", false), {
      client: retryingClient(),
    });
    await waitFor(() => expect(detailCalls(fetch, "old")).toBe(3));
    await waitFor(() => expect(result.current.failed).toBe(true));
    expect(result.current).toMatchObject({ detail: null, loading: true });
  });

  it("reads an unlisted project's detail", async () => {
    stubFetch({ "/api/projects/old": detailOf("old") }, []);
    const { result } = renderHookWithQuery(() => useProjectDetail("old", false));
    await waitFor(() => expect(result.current.detail?.archived).toBe(true));
    expect(result.current).toMatchObject({ loading: false, failed: false });
  });

  it("a body for another project counts as not found", async () => {
    stubFetch({ "/api/projects/old": detailOf("other") }, []);
    const { result } = renderHookWithQuery(() => useProjectDetail("old", false));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.detail).toBeNull();
  });

  it("asks nothing for a listed project", async () => {
    const fetch = stubFetch({}, []);
    const { result } = renderHookWithQuery(() => useProjectDetail("live", true));
    expect(result.current).toMatchObject({ detail: null, loading: false, failed: false });
    await new Promise((r) => setTimeout(r, 20));
    expect(detailCalls(fetch, "live")).toBe(0);
  });
});
