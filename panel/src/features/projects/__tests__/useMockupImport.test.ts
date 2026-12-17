import { act, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { filesQueries, projectsQueries } from "../../../lib/query/keys";
import { renderHookWithQuery } from "../../../test-support/queryWrapper";
import { jsonResponse, stubFetch } from "../../../test-utils";
import { useMockupImport } from "../useMockupImport";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("useMockupImport", () => {
  it("mockup import refreshes today's list", async () => {
    const fetch = stubFetch({
      "/mockups/today": { date: "2026-12-17" },
      "/mockups/import": () =>
        jsonResponse({ files: [{ name: "a.png", relativePath: "p/mockups/2026-12-17-a.png", ok: true }] }),
      "/api/files/index": [],
    });
    const onImported = vi.fn();
    const files = [new File(["x"], "a.png")];
    const hook = renderHookWithQuery(() => useMockupImport({ project: "p", files, onImported }));
    // The Mockups list is drawn from the file index; it is in the cache, as the open tab keeps it.
    hook.client.setQueryData(filesQueries.index().queryKey, []);
    await waitFor(() => expect(hook.result.current.prefix).toBe("2026-12-17-"));
    // The date is read through the cache, under the project's mockupsToday key.
    expect(hook.client.getQueryData(projectsQueries.mockupsToday("p").queryKey)).toEqual({ date: "2026-12-17" });

    await act(() => hook.result.current.submit());

    expect(onImported).toHaveBeenCalledWith(["p/mockups/2026-12-17-a.png"]);
    // The import marks the index stale, so the list shows the new file without waiting for the watcher.
    expect(hook.client.getQueryState(filesQueries.index().queryKey)?.isInvalidated).toBe(true);
    expect(fetch.mock.calls.some(([u]) => String(u).includes("/mockups/import"))).toBe(true);
  });
});
