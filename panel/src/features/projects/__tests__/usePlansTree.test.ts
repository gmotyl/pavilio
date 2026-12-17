import type { QueryClient } from "@tanstack/react-query";
import { act, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startRealtimeBridge, type RealtimeListener } from "../../../lib/query/realtimeBridge";
import { renderHookWithQuery } from "../../../test-support/queryWrapper";
import { usePlanFile, usePlansTree } from "../usePlansTree";

let fetchMock: ReturnType<typeof vi.fn>;
/** The text each absolute plan path's next read answers with. */
let plans: Record<string, string>;
/** The sources every plans-tree read answers with. */
let treeSources: unknown[];
/** Whether every plans-tree read says the tree reads a linked repo. */
let readsLinkedRepos: boolean;

beforeEach(() => {
  plans = {};
  treeSources = [];
  readsLinkedRepos = false;
  fetchMock = vi.fn(async (url: string) => {
    const tree = /^\/api\/projects\/([^/]+)\/plans-tree$/.exec(url);
    if (tree) return new Response(JSON.stringify({ project: tree[1], sources: treeSources, readsLinkedRepos }));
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
  vi.useRealTimers();
});

const LINKED_TASKS = "/r/storefront/openspec/changes/x/tasks.md";
const PROJECT_TASKS = "/ws/projects/p/plans/openspec/changes/y/tasks.md";

const artifact = (absolutePath: string, relativeToProjectsDir: string | null) => ({
  kind: "tasks",
  capability: null,
  filename: "tasks.md",
  modified: 1,
  absolutePath,
  relativeToProjectsDir,
});

/** The project's own OpenSpec store, inside the watched projects root. */
const PROJECT_SOURCE = {
  id: "openspec:project",
  label: "p (OpenSpec)",
  kind: "openspec",
  mode: "store",
  openspecDir: "/ws/projects/p/plans/openspec",
  changes: [
    { changeId: "y", source: "openspec:project", status: "active", archiveDate: null, title: null,
      artifacts: [artifact(PROJECT_TASKS, "p/plans/openspec/changes/y/tasks.md")] },
  ],
};

/** A linked repo's OpenSpec tree: outside the projects root, so no file-change ever names it. */
const LINKED_SOURCE = {
  id: "openspec:repo:storefront",
  label: "storefront (OpenSpec)",
  kind: "openspec",
  mode: "native",
  openspecDir: "/r/storefront/openspec",
  changes: [
    { changeId: "x", source: "openspec:repo:storefront", status: "active", archiveDate: null, title: null,
      artifacts: [artifact(LINKED_TASKS, null)] },
  ],
};

/** Moves the clock past the 30 s a linked-repo read stays fresh. */
function after31s() {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.now() + 31_000);
}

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
    await waitFor(() => expect(first.result.current.data).toEqual({ project: "p", sources: [], readsLinkedRepos: false }));
    first.unmount();

    const again = renderHookWithQuery(() => usePlansTree("p"), { client: first.client });
    // Served from the cache in the first render: no loading state, no second request.
    expect(again.result.current.loading).toBe(false);
    expect(again.result.current.data).toEqual({ project: "p", sources: [], readsLinkedRepos: false });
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

describe("linked-repo plans are re-read on a timer", () => {
  it("a workspace-only tree is not re-read on a revisit, even after 30 s", async () => {
    treeSources = [PROJECT_SOURCE];
    const first = renderHookWithQuery(() => usePlansTree("p"));
    await waitFor(() => expect(first.result.current.data).not.toBeNull());
    first.unmount();

    after31s();
    const again = renderHookWithQuery(() => usePlansTree("p"), { client: first.client });
    expect(again.result.current.loading).toBe(false);
    await act(() => new Promise((resolve) => setTimeout(resolve, 10)));
    expect(treeCalls("p")).toBe(1);
  });

  it("a tree with a linked-repo source is re-read on a revisit after 30 s", async () => {
    treeSources = [PROJECT_SOURCE, LINKED_SOURCE];
    const first = renderHookWithQuery(() => usePlansTree("p"));
    await waitFor(() => expect(first.result.current.data).not.toBeNull());
    first.unmount();

    // Within 30 s the cached tree stands.
    const soon = renderHookWithQuery(() => usePlansTree("p"), { client: first.client });
    await act(() => new Promise((resolve) => setTimeout(resolve, 10)));
    expect(treeCalls("p")).toBe(1);
    soon.unmount();

    after31s();
    const again = renderHookWithQuery(() => usePlansTree("p"), { client: first.client });
    // The cached tree shows at once while the re-read runs.
    expect(again.result.current.loading).toBe(false);
    await waitFor(() => expect(treeCalls("p")).toBe(2));
  });

  it("a tree reading an empty linked repo is re-read on a revisit after 30 s", async () => {
    // The server omits a linked repo's source while it holds no change, so only the flag tells.
    treeSources = [PROJECT_SOURCE];
    readsLinkedRepos = true;
    const first = renderHookWithQuery(() => usePlansTree("p"));
    await waitFor(() => expect(first.result.current.data).not.toBeNull());
    first.unmount();

    after31s();
    renderHookWithQuery(() => usePlansTree("p"), { client: first.client });
    await waitFor(() => expect(treeCalls("p")).toBe(2));
  });

  it("an open linked-repo file is re-read on a revisit after 30 s; a workspace file is not", async () => {
    treeSources = [PROJECT_SOURCE, LINKED_SOURCE];
    plans[LINKED_TASKS] = "- [ ] a";
    plans[PROJECT_TASKS] = "- [ ] b";
    const readCalls = (abs: string) => callsTo(`/api/projects/p/plans/read?path=${encodeURIComponent(abs)}`);
    const open = (client?: QueryClient) =>
      renderHookWithQuery(
        () => ({ tree: usePlansTree("p"), linked: usePlanFile("p", LINKED_TASKS), own: usePlanFile("p", PROJECT_TASKS) }),
        client ? { client } : {},
      );
    const first = open();
    await waitFor(() => expect(first.result.current.tree.data).not.toBeNull());
    await waitFor(() => expect(first.result.current.linked.content).toBe("- [ ] a"));
    await waitFor(() => expect(first.result.current.own.content).toBe("- [ ] b"));
    first.unmount();

    plans[LINKED_TASKS] = "- [x] a";
    after31s();
    const again = open(first.client);
    expect(again.result.current.linked.content).toBe("- [ ] a");
    await waitFor(() => expect(again.result.current.linked.content).toBe("- [x] a"));
    expect(readCalls(LINKED_TASKS)).toBe(2);
    expect(readCalls(PROJECT_TASKS)).toBe(1);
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
