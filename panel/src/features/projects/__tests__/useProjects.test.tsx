import { describe, it, expect } from "vitest";
import { act, waitFor } from "@testing-library/react";
import { jsonResponse, stubFetch } from "../../../test-utils";
import { renderHookWithQuery, testQueryClient } from "../../../test-support/queryWrapper";
import { refreshProjects, useProjects } from "../useProjects";

const projectCalls = (fetch: ReturnType<typeof stubFetch>) =>
  fetch.mock.calls.filter(([u]) => String(u) === "/api/projects").length;

const project = (present: boolean) => [{ name: "a", repos: [{ name: "r", path: "/r", present }] }];

describe("useProjects", () => {
  it("concurrent useProjects consumers share one request", async () => {
    const fetch = stubFetch({ "/api/projects": project(true) }, []);
    const { result } = renderHookWithQuery(() => [useProjects(), useProjects(), useProjects()]);
    await waitFor(() => expect(result.current.every((list) => list.length === 1)).toBe(true));
    expect(projectCalls(fetch)).toBe(1);
  });

  it("starts as an empty list and then reads the server's", async () => {
    stubFetch({ "/api/projects": project(true) }, []);
    const { result } = renderHookWithQuery(() => useProjects());
    expect(result.current).toEqual([]);
    await waitFor(() => expect(result.current[0]?.name).toBe("a"));
  });

  it("refreshProjects refetches the list once", async () => {
    const fetch = stubFetch({ "/api/projects": project(true) }, []);
    const client = testQueryClient();
    renderHookWithQuery(() => [useProjects(), useProjects()], { client });
    await waitFor(() => expect(projectCalls(fetch)).toBe(1));
    await act(async () => refreshProjects(client));
    expect(projectCalls(fetch)).toBe(2);
  });

  it("a failed refetch keeps the last list", async () => {
    const pending: ((r: Response) => void)[] = [];
    stubFetch({ "/api/projects": () => new Promise<Response>((r) => pending.push(r)) }, []);
    const client = testQueryClient();
    const { result } = renderHookWithQuery(() => useProjects(), { client });
    await waitFor(() => expect(pending).toHaveLength(1));
    await act(async () => pending[0](jsonResponse(project(true))));
    await waitFor(() => expect(result.current[0]?.repos[0]?.present).toBe(true));

    const refreshed = refreshProjects(client);
    await waitFor(() => expect(pending).toHaveLength(2));
    await act(async () => {
      pending[1](new Response("boom", { status: 500 }));
      await refreshed;
    });
    expect(result.current[0]?.repos[0]?.present).toBe(true);
  });
});
