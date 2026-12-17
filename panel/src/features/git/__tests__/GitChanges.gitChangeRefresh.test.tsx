import { describe, it, expect, beforeEach } from "vitest";
import { screen, waitFor, act } from "@testing-library/react";
import GitChanges from "../GitChanges";
import { queryWrapper } from "../../../test-support/queryWrapper";
import { renderWithRouter, mockFetchResponses } from "../../../test-utils";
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
});
