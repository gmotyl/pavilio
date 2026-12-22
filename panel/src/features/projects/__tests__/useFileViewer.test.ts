import { act, waitFor } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { MemoryRouter, useNavigate } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startRealtimeBridge, type RealtimeListener } from "../../../lib/query/realtimeBridge";
import { renderHookWithQuery } from "../../../test-support/queryWrapper";
import { ActiveFileProvider, useActiveFile } from "../../explorer/useActiveFile";
import { MOCKUP_MAX_SOURCE_BYTES } from "../mockupFiles";
import { useFileViewer } from "../useFileViewer";

let fetchMock: ReturnType<typeof vi.fn>;
/** The text each path's next read answers with; a path absent from it answers 404. */
let files: Record<string, string>;

beforeEach(() => {
  files = {};
  fetchMock = vi.fn(async (url: string) => {
    const path = decodeURI(url.replace(/^\/api\/files\/read\//, "").split("?")[0]);
    if (!(path in files)) return new Response(JSON.stringify({ error: "File not found" }), { status: 404 });
    return new Response(JSON.stringify({ path, absolutePath: `/ws/projects/${path}`, content: files[path] }));
  });
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const readsOf = (path: string) =>
  fetchMock.mock.calls.filter(([url]) => (url as string).split("?")[0] === `/api/files/read/${path}`).length;

function renderViewer(file: string) {
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(MemoryRouter, { initialEntries: [`/projects/p/notes?file=${file}`] }, children);
  return renderHookWithQuery(() => useFileViewer({ project: "p", section: "notes" }), { wrapper });
}

/** A stand-in for the realtime channel, publishing synchronously as the channel does. */
function fakeChannel() {
  const listeners = new Set<RealtimeListener>();
  return {
    subscribe: (listener: RealtimeListener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    publish(frame: { type: string; [key: string]: unknown }) {
      for (const listener of [...listeners]) listener(frame);
    },
  };
}

describe("useFileViewer", () => {
  it("reopening a file reads it from the cache", async () => {
    files = { "p/notes/a.md": "# A", "p/notes/b.md": "# B" };
    const { result } = renderViewer("p/notes/a.md");
    await waitFor(() => expect(result.current.content).toBe("# A"));

    act(() => result.current.setSelectedFile("p/notes/b.md"));
    await waitFor(() => expect(result.current.content).toBe("# B"));

    act(() => result.current.setSelectedFile("p/notes/a.md"));
    // Served from the cache in the same render: no loading state, no second request.
    expect(result.current.loading).toBe(false);
    expect(result.current.content).toBe("# A");
    expect(result.current.absolutePath).toBe("/ws/projects/p/notes/a.md");
    expect(readsOf("p/notes/a.md")).toBe(1);
  });

  it("file-change for the open file refreshes it", async () => {
    files = { "p/notes/a.md": "# A" };
    const { result, client } = renderViewer("p/notes/a.md");
    const channel = fakeChannel();
    const stop = startRealtimeBridge(client, channel.subscribe);
    try {
      await waitFor(() => expect(result.current.content).toBe("# A"));

      files["p/notes/a.md"] = "# A, edited";
      channel.publish({ type: "file-change", event: "change", path: "/ws/projects/p/notes/a.md" });
      await waitFor(() => expect(result.current.content).toBe("# A, edited"));
      expect(readsOf("p/notes/a.md")).toBe(2);
    } finally {
      stop();
    }
  });

  it("file-change for a mockup refreshes its capped read", async () => {
    files = { "p/mockups/x.html": "<p>1</p>" };
    const { result, client } = renderViewer("p/mockups/x.html");
    const channel = fakeChannel();
    const stop = startRealtimeBridge(client, channel.subscribe);
    try {
      await waitFor(() => expect(result.current.content).toBe("<p>1</p>"));
      expect(fetchMock.mock.calls[0][0]).toBe(`/api/files/read/p/mockups/x.html?maxBytes=${MOCKUP_MAX_SOURCE_BYTES}`);

      files["p/mockups/x.html"] = "<p>2</p>";
      channel.publish({ type: "file-change", event: "change", path: "/ws/projects/p/mockups/x.html" });
      await waitFor(() => expect(result.current.content).toBe("<p>2</p>"));
    } finally {
      stop();
    }
  });

  it("a raster mockup is read for its path only", async () => {
    files = { "p/mockups/x.png": "" };
    const { result } = renderViewer("p/mockups/x.png");
    await waitFor(() => expect(result.current.absolutePath).toBe("/ws/projects/p/mockups/x.png"));
    expect(fetchMock.mock.calls[0][0]).toBe("/api/files/read/p/mockups/x.png?meta=1");
  });

  it("a failed read ends loading with nothing and drops the selection", async () => {
    const { result } = renderViewer("p/notes/missing.md");
    await waitFor(() => expect(result.current.selectedFile).toBeNull());
    expect(result.current.loading).toBe(false);
    expect(result.current.content).toBe("");
    expect(result.current.absolutePath).toBe("");
  });
});

describe("useFileViewer active file", () => {
  /** The viewer beside the shared active file (what the Explorer highlights) and a navigator. */
  function renderWithActiveFile(section: string, entry: string) {
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(
        MemoryRouter,
        { initialEntries: [entry] },
        createElement(ActiveFileProvider, null, children),
      );
    return renderHookWithQuery(
      ({ section }: { section: string }) => ({
        viewer: useFileViewer({ project: "p", section }),
        active: useActiveFile(),
        navigate: useNavigate(),
      }),
      { wrapper, initialProps: { section } },
    );
  }

  it("follows a link to another file", async () => {
    files = { "p/notes/a.md": "# A", "p/notes/b.md": "# B" };
    const { result } = renderWithActiveFile("notes", "/project/p/notes");
    act(() => result.current.viewer.setSelectedFile("p/notes/a.md"));
    expect(result.current.active.activeFile).toBe("p/notes/a.md");

    act(() => void result.current.navigate("/project/p/notes?file=p%2Fnotes%2Fb.md"));
    await waitFor(() => expect(result.current.viewer.content).toBe("# B"));
    expect(result.current.active.activeFile).toBe("p/notes/b.md");
  });

  it("clears with the selection", async () => {
    files = { "p/notes/a.md": "# A" };
    const { result } = renderWithActiveFile("notes", "/project/p/notes?file=p%2Fnotes%2Fa.md");
    await waitFor(() => expect(result.current.active.activeFile).toBe("p/notes/a.md"));

    act(() => result.current.viewer.setSelectedFile(null));
    expect(result.current.viewer.selectedFile).toBeNull();
    expect(result.current.active.activeFile).toBeNull();
  });

  it("clears on navigating to a section with nothing open", async () => {
    files = { "p/notes/a.md": "# A" };
    const { result, rerender } = renderWithActiveFile("notes", "/project/p/notes?file=p%2Fnotes%2Fa.md");
    await waitFor(() => expect(result.current.active.activeFile).toBe("p/notes/a.md"));

    // One commit, as the router changes the section and the search params together.
    act(() => {
      result.current.navigate("/project/p/mockups");
      rerender({ section: "mockups" });
    });
    expect(result.current.viewer.selectedFile).toBeNull();
    expect(result.current.active.activeFile).toBeNull();
  });

  it("is left alone by a section that does not own ?file=", () => {
    files = { "p/notes/a.md": "# A" };
    const { result, rerender } = renderWithActiveFile("notes", "/project/p/notes");
    act(() => result.current.viewer.setSelectedFile("p/notes/a.md"));

    rerender({ section: "repos" });
    act(() => void result.current.navigate("/project/p/repos?file=src%2Fx.ts"));
    expect(result.current.active.activeFile).toBe("p/notes/a.md");
  });
});
