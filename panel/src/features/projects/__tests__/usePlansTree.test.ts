import { act, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startRealtimeBridge, type RealtimeListener } from "../../../lib/query/realtimeBridge";
import { renderHookWithQuery } from "../../../test-support/queryWrapper";
import { usePlanFile, usePlansTree } from "../usePlansTree";

let fetchMock: ReturnType<typeof vi.fn>;
/** The text each absolute plan path's next read answers with. */
let plans: Record<string, string>;

beforeEach(() => {
  plans = {};
  fetchMock = vi.fn(async (url: string) => {
    const tree = /^\/api\/projects\/([^/]+)\/plans-tree$/.exec(url);
    if (tree) return new Response(JSON.stringify({ project: tree[1], sources: [] }));
    const read = /\/plans\/read\?path=(.+)$/.exec(url);
    if (read) {
      const path = decodeURIComponent(read[1]);
      if (!(path in plans)) return new Response(JSON.stringify({ error: "File not found" }), { status: 404 });
      return new Response(JSON.stringify({ content: plans[path] }));
    }
    return new Response("null", { status: 404 });
  });
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const callsTo = (url: string) => fetchMock.mock.calls.filter(([u]) => u === url).length;
const treeCalls = (p: string) => callsTo(`/api/projects/${p}/plans-tree`);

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

describe("usePlansTree", () => {
  it("plans tree revisit sends no request", async () => {
    const first = renderHookWithQuery(() => usePlansTree("p"));
    await waitFor(() => expect(first.result.current.data).toEqual({ project: "p", sources: [] }));
    first.unmount();

    const again = renderHookWithQuery(() => usePlansTree("p"), { client: first.client });
    // Served from the cache in the first render: no loading state, no second request.
    expect(again.result.current.loading).toBe(false);
    expect(again.result.current.data).toEqual({ project: "p", sources: [] });
    expect(treeCalls("p")).toBe(1);
  });

  it("project switch and back reuses the cached tree", async () => {
    const { result, rerender } = renderHookWithQuery(({ name }) => usePlansTree(name), {
      initialProps: { name: "p" },
    });
    await waitFor(() => expect(result.current.data?.project).toBe("p"));

    rerender({ name: "q" });
    // Another project's tree never shows under this one.
    expect(result.current.data).toBeNull();
    await waitFor(() => expect(result.current.data?.project).toBe("q"));

    rerender({ name: "p" });
    expect(result.current.loading).toBe(false);
    expect(result.current.data?.project).toBe("p");
    expect(treeCalls("p")).toBe(1);
  });

  it("a file added under the plans root refetches the tree once", async () => {
    const { result, client } = renderHookWithQuery(() => usePlansTree("p"));
    const channel = fakeChannel();
    const stop = startRealtimeBridge(client, channel.subscribe);
    try {
      await waitFor(() => expect(result.current.data).not.toBeNull());

      channel.publish({ type: "file-change", event: "add", path: "/ws/projects/p/plans/new.md" });
      await waitFor(() => expect(treeCalls("p")).toBe(2));
      // Another project's plan does not touch this tree.
      channel.publish({ type: "file-change", event: "add", path: "/ws/projects/q/plans/new.md" });
      await act(() => new Promise((resolve) => setTimeout(resolve, 10)));
      expect(treeCalls("p")).toBe(2);
    } finally {
      stop();
    }
  });
});

describe("usePlanFile", () => {
  it("file-change for the open plan refreshes it", async () => {
    const abs = "/ws/projects/p/plans/openspec/changes/x/design.md";
    plans[abs] = "# Design";
    const { result, client } = renderHookWithQuery(() => usePlanFile("p", abs));
    const channel = fakeChannel();
    const stop = startRealtimeBridge(client, channel.subscribe);
    try {
      await waitFor(() => expect(result.current.content).toBe("# Design"));

      plans[abs] = "# Design, edited";
      channel.publish({ type: "file-change", event: "change", path: abs });
      await waitFor(() => expect(result.current.content).toBe("# Design, edited"));
      expect(callsTo(`/api/projects/p/plans/read?path=${encodeURIComponent(abs)}`)).toBe(2);
    } finally {
      stop();
    }
  });

  it("reports a failed read as the error, with no content", async () => {
    const { result } = renderHookWithQuery(() => usePlanFile("p", "/ws/projects/p/plans/gone.md"));
    await waitFor(() => expect(result.current.error).toBe("File not found"));
    expect(result.current.content).toBeNull();
  });
});
