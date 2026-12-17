import { describe, it, expect, beforeEach } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import { screen, waitFor, act } from "@testing-library/react";
import GitChanges from "../GitChanges";
import { queryWrapper } from "../../../test-support/queryWrapper";
import { renderWithRouter, mockFetchResponses } from "../../../test-utils";
import { queryDefaults } from "../../../lib/query/queryClient";
import { useRealtimeBridge, type RealtimeFrameLike, type RealtimeListener } from "../../../lib/query/realtimeBridge";

// A stand-in for the realtime channel: `push` delivers a frame to the bridge, as the server would.
let listener: RealtimeListener = () => {};
const subscribe = (l: RealtimeListener) => {
  listener = l;
  return () => {};
};
const push = (frame: RealtimeFrameLike) => act(() => listener(frame));

/** The app's realtime bridge, which turns `git-change` into a refetch of every git read. */
function Bridge() {
  useRealtimeBridge(subscribe);
  return null;
}

/**
 * Regression: auto-sync commits and pushes the data paths, but only broadcast
 * `sync-status`. GitChanges subscribed to nothing, so the file list stayed frozen at
 * page-load state — files already committed kept showing, which reads as "sync did
 * nothing". See the 2026-07-29 report: "I clicked the sync button and they are still there."
 */
describe("GitChanges refreshes on git-change", () => {
  beforeEach(() => {
    mockFetchResponses({
      "/api/git/status": [{ status: "M", path: "projects/p/note.md" }],
      "/api/git/branch": { branch: "main" },
      "/api/git/suggest-message": { suggestion: "update(p): " },
      "/api/git/branches": { current: "main", branches: ["main"] },
      "/api/git/worktrees": [],
    });
  });

  it("refetches the file list when the server broadcasts git-change", async () => {
    renderWithRouter(
      <>
        <Bridge />
        <GitChanges showCommit />
      </>,
      { wrapper: queryWrapper().wrapper },
    );
    await waitFor(() =>
      expect(screen.getByText("projects/p/note.md")).toBeInTheDocument(),
    );

    // Sync committed the file: the next status call returns an empty tree.
    mockFetchResponses({
      "/api/git/status": [],
      "/api/git/branch": { branch: "main" },
      "/api/git/suggest-message": { suggestion: "update(p): " },
      "/api/git/branches": { current: "main", branches: ["main"] },
      "/api/git/worktrees": [],
    });

    push({ type: "git-change" });

    await waitFor(() =>
      expect(screen.queryByText("projects/p/note.md")).not.toBeInTheDocument(),
    );
    expect(screen.getByText("No changes")).toBeInTheDocument();
  });

  it("ignores unrelated realtime messages", async () => {
    renderWithRouter(
      <>
        <Bridge />
        <GitChanges showCommit />
      </>,
      { wrapper: queryWrapper().wrapper },
    );
    await waitFor(() =>
      expect(screen.getByText("projects/p/note.md")).toBeInTheDocument(),
    );

    mockFetchResponses({
      "/api/git/status": [],
      "/api/git/branch": { branch: "main" },
      "/api/git/suggest-message": { suggestion: "update(p): " },
      "/api/git/branches": { current: "main", branches: ["main"] },
      "/api/git/worktrees": [],
    });

    push({ type: "sync-status", state: "synced" });

    // sync-status must not trigger a refetch on its own — the list is unchanged.
    expect(screen.getByText("projects/p/note.md")).toBeInTheDocument();
  });

  it("/git remount within 30 s re-reads status", async () => {
    // The app's freshness (30 s): a Code tab revisit inside it reuses the cache, /git must not.
    const client = new QueryClient({ defaultOptions: { queries: { ...queryDefaults.queries, retry: false } } });
    const first = renderWithRouter(<GitChanges showCommit />, { wrapper: queryWrapper(client).wrapper });
    await waitFor(() => expect(screen.getByText("projects/p/note.md")).toBeInTheDocument());
    first.unmount();

    // An agent commits the file; edits emit only file-change, never git-change.
    const fetch = mockFetchResponses({
      "/api/git/status": [],
      "/api/git/branch": { branch: "feat" },
      "/api/git/suggest-message": { suggestion: "next(p): " },
      "/api/git/branches": { current: "feat", branches: ["main", "feat"] },
      "/api/git/worktrees": [],
    });
    renderWithRouter(<GitChanges showCommit />, { wrapper: queryWrapper(client).wrapper });

    await waitFor(() => expect(screen.getByText("No changes")).toBeInTheDocument());
    const paths = fetch.mock.calls.map(([u]) => new URL(String(u), "http://x").pathname);
    for (const read of ["/api/git/status", "/api/git/branch", "/api/git/suggest-message"])
      expect(paths, read).toContain(read);
  });
});
