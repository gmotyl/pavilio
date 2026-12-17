import type { QueryClient } from "@tanstack/react-query";
import { waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startRealtimeBridge, type RealtimeListener } from "../../../lib/query/realtimeBridge";
import { renderHookWithQuery } from "../../../test-support/queryWrapper";
import { useContextFile, useProjectContext } from "../useProjectContext";

let fetchMock: ReturnType<typeof vi.fn>;
/** The text each absolute context path's next read answers with. */
let files: Record<string, string>;
/** What every listing read answers with, besides `project`. */
let listingBody: Record<string, unknown>;

const EMPTY = { sources: [], contexts: [], adrs: [] };

beforeEach(() => {
  files = {};
  listingBody = EMPTY;
  fetchMock = vi.fn(async (url: string) => {
    const listing = /^\/api\/projects\/([^/]+)\/context$/.exec(url);
    if (listing) return new Response(JSON.stringify({ project: listing[1], ...listingBody }));
    const read = /\/context\/read\?path=(.+)$/.exec(url);
    if (read) {
      const path = decodeURIComponent(read[1]);
      if (!(path in files)) return new Response(JSON.stringify({ error: "File not found" }), { status: 404 });
      return new Response(JSON.stringify({ content: files[path] }));
    }
    return new Response("null", { status: 404 });
  });
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const PROJECT_CONTEXT = "/ws/projects/p/CONTEXT.md";
const LINKED_CONTEXT = "/r/storefront/CONTEXT.md";

const contextFile = (source: string, absolutePath: string, relativeToProjectsDir: string | null) => ({
  source,
  filename: "CONTEXT.md",
  absolutePath,
  modified: 1,
  relativeToProjectsDir,
});

const PROJECT_ONLY = {
  sources: [{ id: "project", label: "p", absoluteRoot: "/ws/projects/p" }],
  contexts: [contextFile("project", PROJECT_CONTEXT, "p/CONTEXT.md")],
  adrs: [],
};

const WITH_LINKED_REPO = {
  sources: [
    ...PROJECT_ONLY.sources,
    { id: "repo:storefront", label: "storefront", absoluteRoot: "/r/storefront" },
  ],
  contexts: [...PROJECT_ONLY.contexts, contextFile("repo:storefront", LINKED_CONTEXT, null)],
  adrs: [],
};

/** Moves the clock past the 30 s a linked-repo read stays fresh. */
function after31s() {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.now() + 31_000);
}

const callsTo = (url: string) => fetchMock.mock.calls.filter(([u]) => u === url).length;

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

/**
 * Let the bridge flush, then let any refetch it started land: the bridge applies one tick's
 * frames from a zero-delay timer, so a timer queued after the publishes runs after that flush,
 * and an invalidation it made has already started its refetch by then.
 */
async function settle(client: QueryClient): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
  await waitFor(() => expect(client.isFetching()).toBe(0));
}

describe("useProjectContext", () => {
  it("context revisit sends no request", async () => {
    const first = renderHookWithQuery(() => useProjectContext("p"));
    await waitFor(() => expect(first.result.current.data?.project).toBe("p"));
    first.unmount();

    const again = renderHookWithQuery(() => useProjectContext("p"), { client: first.client });
    // Served from the cache in the first render: no loading state, no second request.
    expect(again.result.current.loading).toBe(false);
    expect(again.result.current.data?.project).toBe("p");
    expect(callsTo("/api/projects/p/context")).toBe(1);
  });

  it("a CONTEXT.md change refetches the listing once", async () => {
    const { result, client } = renderHookWithQuery(() => useProjectContext("p"));
    const channel = fakeChannel();
    const stop = startRealtimeBridge(client, channel.subscribe);
    try {
      await waitFor(() => expect(result.current.data).not.toBeNull());
      channel.publish({ type: "file-change", event: "change", path: "/ws/projects/p/CONTEXT.md" });
      await waitFor(() => expect(callsTo("/api/projects/p/context")).toBe(2));
    } finally {
      stop();
    }
  });

  it("a change outside the context sources or in another project does not refetch", async () => {
    const { result, client } = renderHookWithQuery(() => useProjectContext("p"));
    const channel = fakeChannel();
    const stop = startRealtimeBridge(client, channel.subscribe);
    try {
      await waitFor(() => expect(result.current.data).not.toBeNull());
      channel.publish({ type: "file-change", event: "change", path: "/ws/projects/p/notes/2026-12-17-a.md" });
      channel.publish({ type: "file-change", event: "change", path: "/ws/projects/q/CONTEXT.md" });
      await settle(client);
      expect(client.getQueryState(["projects", "p", "context"])?.isInvalidated).toBe(false);
      expect(callsTo("/api/projects/p/context")).toBe(1);
    } finally {
      stop();
    }
  });
});

describe("linked-repo context is re-read on a timer", () => {
  it("a workspace-only listing is not re-read on a revisit, even after 30 s", async () => {
    listingBody = PROJECT_ONLY;
    const first = renderHookWithQuery(() => useProjectContext("p"));
    await waitFor(() => expect(first.result.current.data).not.toBeNull());
    first.unmount();

    after31s();
    const again = renderHookWithQuery(() => useProjectContext("p"), { client: first.client });
    expect(again.result.current.loading).toBe(false);
    await settle(first.client);
    expect(callsTo("/api/projects/p/context")).toBe(1);
  });

  it("a listing with a linked repo is re-read on a revisit after 30 s", async () => {
    listingBody = WITH_LINKED_REPO;
    const first = renderHookWithQuery(() => useProjectContext("p"));
    await waitFor(() => expect(first.result.current.data).not.toBeNull());
    first.unmount();

    after31s();
    const again = renderHookWithQuery(() => useProjectContext("p"), { client: first.client });
    expect(again.result.current.loading).toBe(false);
    await waitFor(() => expect(callsTo("/api/projects/p/context")).toBe(2));
  });

  it("an open linked-repo file is re-read on a revisit after 30 s; a workspace file is not", async () => {
    listingBody = WITH_LINKED_REPO;
    files[LINKED_CONTEXT] = "# Repo";
    files[PROJECT_CONTEXT] = "# Project";
    const readCalls = (abs: string) => callsTo(`/api/projects/p/context/read?path=${encodeURIComponent(abs)}`);
    const open = (client?: QueryClient) =>
      renderHookWithQuery(
        () => ({
          listing: useProjectContext("p"),
          linked: useContextFile("p", LINKED_CONTEXT),
          own: useContextFile("p", PROJECT_CONTEXT),
        }),
        client ? { client } : {},
      );
    const first = open();
    await waitFor(() => expect(first.result.current.listing.data).not.toBeNull());
    await waitFor(() => expect(first.result.current.linked.content).toBe("# Repo"));
    await waitFor(() => expect(first.result.current.own.content).toBe("# Project"));
    first.unmount();

    files[LINKED_CONTEXT] = "# Repo, edited";
    after31s();
    const again = open(first.client);
    await waitFor(() => expect(again.result.current.linked.content).toBe("# Repo, edited"));
    expect(readCalls(LINKED_CONTEXT)).toBe(2);
    expect(readCalls(PROJECT_CONTEXT)).toBe(1);
  });
});

describe("useContextFile", () => {
  it("file-change for the open context file refreshes it", async () => {
    const abs = "/ws/projects/p/CONTEXT.md";
    files[abs] = "# Context";
    const { result, client } = renderHookWithQuery(() => useContextFile("p", abs));
    const channel = fakeChannel();
    const stop = startRealtimeBridge(client, channel.subscribe);
    try {
      await waitFor(() => expect(result.current.content).toBe("# Context"));

      files[abs] = "# Context, edited";
      channel.publish({ type: "file-change", event: "change", path: abs });
      await waitFor(() => expect(result.current.content).toBe("# Context, edited"));
      expect(callsTo(`/api/projects/p/context/read?path=${encodeURIComponent(abs)}`)).toBe(2);
    } finally {
      stop();
    }
  });
});
