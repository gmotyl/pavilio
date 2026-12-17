import { act, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { jsonResponse, stubFetch } from "../../../test-utils";
import { renderHookWithQuery } from "../../../test-support/queryWrapper";
import { startRealtimeBridge, type RealtimeListener } from "../../../lib/query/realtimeBridge";
import { useCommitFiles, useGitLog } from "../useGitHistory";

const COMMIT = { sha: "a".repeat(40), shortSha: "aaaaaaa", message: "feat: x", author: "me", date: "2026-12-17T08:00:00Z" };

afterEach(() => vi.unstubAllGlobals());

const calls = (fetch: ReturnType<typeof stubFetch>, fragment: string) =>
  fetch.mock.calls.map(([u]) => String(u)).filter((u) => u.includes(fragment));

describe("useGitLog", () => {
  it("a retry after a failed log read shows loading, then the commits", async () => {
    let fail = true;
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    const fetch = stubFetch({
      "/api/git/log": async () => {
        if (fail) return jsonResponse({ error: "boom" }, { status: 500 });
        await held;
        return jsonResponse([COMMIT]);
      },
    });
    const { result } = renderHookWithQuery(() => useGitLog("/r"));
    await waitFor(() => expect(result.current.status).toBe("error"));

    fail = false;
    act(() => result.current.reload());
    await waitFor(() => expect(result.current.status).toBe("loading"));
    release();
    await waitFor(() => expect(result.current).toMatchObject({ status: "ready", commits: [COMMIT] }));
    expect(calls(fetch, "/api/git/log")).toEqual(["/api/git/log?limit=30&repo=%2Fr", "/api/git/log?limit=30&repo=%2Fr"]);
  });
});

describe("useCommitFiles", () => {
  it("git-change does not re-read commit-files", async () => {
    const fetch = stubFetch({ "/api/git/commit-files": [{ status: "M", path: "x.ts" }], "/api/git/log": [COMMIT] });
    const { result, client } = renderHookWithQuery(() => ({ files: useCommitFiles("/r", COMMIT.sha), log: useGitLog("/r") }));
    let push: RealtimeListener = () => {};
    const stop = startRealtimeBridge(client, (l) => ((push = l), () => {}));
    await waitFor(() => expect(result.current.files.files).toEqual([{ status: "M", path: "x.ts" }]));
    await waitFor(() => expect(result.current.log.status).toBe("ready"));

    act(() => push({ type: "git-change" }));
    // The log is a timed read: its refetch shows the frame was applied.
    await waitFor(() => expect(calls(fetch, "/api/git/log")).toHaveLength(2));
    expect(calls(fetch, "/api/git/commit-files")).toHaveLength(1);
    stop();
  });

  it("a commit's files are read once per sha", async () => {
    const fetch = stubFetch({ "/api/git/commit-files": [{ status: "M", path: "x.ts" }] });
    const { result, rerender } = renderHookWithQuery(({ sha }) => useCommitFiles("/r", sha), {
      initialProps: { sha: COMMIT.sha as string | null },
    });
    await waitFor(() => expect(result.current.files).toEqual([{ status: "M", path: "x.ts" }]));

    // Leaving the commit and picking it again reads nothing: a sha's files never change.
    rerender({ sha: null });
    expect(result.current).toMatchObject({ files: [], loading: false });
    rerender({ sha: COMMIT.sha });
    expect(result.current.files).toEqual([{ status: "M", path: "x.ts" }]);
    await act(async () => {});
    expect(calls(fetch, "/api/git/commit-files")).toHaveLength(1);
  });
});
