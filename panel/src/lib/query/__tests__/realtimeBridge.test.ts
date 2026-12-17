import { QueryClient, type QueryKey } from "@tanstack/react-query";
import { renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { queryWrapper, testQueryClient } from "../../../test-support/queryWrapper";
import { filesQueries, projectsQueries, scriptsQueries } from "../keys";
import { startRealtimeBridge, useRealtimeBridge, type RealtimeListener } from "../realtimeBridge";

/** A stand-in for the realtime channel: frames are published synchronously, as the channel does. */
function fakeChannel() {
  const listeners = new Set<RealtimeListener>();
  return {
    subscribe: vi.fn((listener: RealtimeListener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    }),
    publish(frame: { type: string; [key: string]: unknown }) {
      for (const listener of [...listeners]) listener(frame);
    },
    get size() {
      return listeners.size;
    },
  };
}

/** The keys every test seeds: two projects' reads, the files domain, scripts and two git reads. */
const SEEDED: QueryKey[] = [
  projectsQueries.list().queryKey,
  ...(["p", "q"] as const).flatMap((p) => [
    projectsQueries.detail(p).queryKey,
    projectsQueries.plans(p).queryKey,
    projectsQueries.context(p).queryKey,
    projectsQueries.wiki(p).queryKey,
    projectsQueries.mockupsToday(p).queryKey,
  ]),
  filesQueries.index().queryKey,
  filesQueries.read("p/plans/x.md").queryKey,
  filesQueries.read("q/plans/x.md").queryKey,
  scriptsQueries.list().queryKey,
  ["git", "repo-a", "status"],
  ["git", "repo-b", "log"],
];

function seeded(): QueryClient {
  const client = new QueryClient();
  for (const key of SEEDED) client.setQueryData(key, "cached");
  return client;
}

/** The seeded keys the bridge marked stale, in seeding order. */
function invalidated(client: QueryClient): QueryKey[] {
  return SEEDED.filter((key) => client.getQueryState(key)?.isInvalidated);
}

let stop: (() => void) | undefined;
afterEach(() => {
  stop?.();
  stop = undefined;
});

function bridged() {
  const client = seeded();
  const channel = fakeChannel();
  stop = startRealtimeBridge(client, channel.subscribe);
  return { client, channel };
}

describe("realtime bridge", () => {
  it("file-change invalidates the file, the index and its project's plans", () => {
    // The watcher sends chokidar's absolute path; the AC's workspace-relative form must work too.
    for (const path of ["/srv/ws/projects/p/plans/x.md", "projects/p/plans/x.md"]) {
      const { client, channel } = bridged();
      channel.publish({ type: "file-change", event: "change", path });
      expect(invalidated(client), path).toEqual([
        ["projects", "p", "plans"],
        ["files", "index"],
        ["files", "read", "p/plans/x.md"],
      ]);
      stop?.();
    }
  });

  it("file-change under wiki invalidates only that project's wiki", () => {
    const { client, channel } = bridged();
    channel.publish({ type: "file-change", event: "add", path: "/srv/ws/projects/p/wiki/concepts/a.md" });
    expect(invalidated(client)).toEqual([["projects", "p", "wiki"], ["files", "index"]]);
  });

  it.each([
    ["/srv/ws/projects/p/CONTEXT.md", "context"],
    ["/srv/ws/projects/p/CONTEXT-MAP.md", "context"],
    ["/srv/ws/projects/p/adr/0001-x.md", "context"],
    ["/srv/ws/projects/p/docs/adr/0002-y.md", "context"],
    ["/srv/ws/projects/p/specs/s.md", "context"],
    ["/srv/ws/projects/archived/p/CONTEXT.md", "context"],
    ["/srv/ws/projects/p/mockups/2026-12-17/a.html", "mockupsToday"],
  ])("file-change at %s invalidates only that project's %s", (path, read) => {
    const { client, channel } = bridged();
    channel.publish({ type: "file-change", event: "change", path });
    expect(invalidated(client)).toEqual([["projects", "p", read], ["files", "index"]]);
  });

  it("a living OpenSpec spec under the plans root invalidates the project's plans and context", () => {
    const { client, channel } = bridged();
    channel.publish({ type: "file-change", event: "change", path: "/srv/ws/projects/p/plans/openspec/specs/cap/spec.md" });
    expect(invalidated(client)).toEqual([
      ["projects", "p", "plans"],
      ["projects", "p", "context"],
      ["files", "index"],
    ]);
  });

  it("PROJECT.md change invalidates projects list and detail", () => {
    const { client, channel } = bridged();
    channel.publish({ type: "file-change", event: "change", path: "/srv/ws/projects/p/PROJECT.md" });
    expect(invalidated(client)).toEqual([["projects", "list"], ["projects", "p", "detail"], ["files", "index"]]);
  });

  it("projects-change invalidates projects reads", () => {
    const { client, channel } = bridged();
    channel.publish({ type: "projects-change" });
    expect(invalidated(client)).toEqual(SEEDED.filter((key) => key[0] === "projects"));
  });

  it("git-change invalidates every git read", () => {
    const { client, channel } = bridged();
    channel.publish({ type: "git-change" });
    expect(invalidated(client)).toEqual([["git", "repo-a", "status"], ["git", "repo-b", "log"]]);
  });

  it("reconnect invalidates everything", () => {
    for (const frame of [{ type: "file-change", event: "reconnect", path: "" }, { type: "realtime-reconnect" }]) {
      const { client, channel } = bridged();
      channel.publish(frame);
      expect(invalidated(client), frame.type).toEqual(SEEDED);
      stop?.();
    }
  });

  it("ignores frames it has no reads for", () => {
    const { client, channel } = bridged();
    channel.publish({ type: "agent-change" });
    channel.publish({ type: "file-change", event: "change" });
    expect(invalidated(client)).toEqual([]);
  });

  it("batched frames are all applied", () => {
    const { client, channel } = bridged();
    // Two frames in one tick: a hook reading `useWebSocket` would see only the second.
    channel.publish({ type: "file-change", event: "change", path: "/srv/ws/projects/p/wiki/a.md" });
    channel.publish({ type: "git-change" });
    expect(invalidated(client)).toEqual([
      ["projects", "p", "wiki"],
      ["files", "index"],
      ["git", "repo-a", "status"],
      ["git", "repo-b", "log"],
    ]);
  });

  it("stops applying frames once stopped", () => {
    const { client, channel } = bridged();
    stop?.();
    stop = undefined;
    expect(channel.size).toBe(0);
    channel.publish({ type: "git-change" });
    expect(invalidated(client)).toEqual([]);
  });

  it("a StrictMode double mount applies each frame once", () => {
    const channel = fakeChannel();
    const { client, wrapper } = queryWrapper(testQueryClient());
    const invalidate = vi.spyOn(client, "invalidateQueries");

    const { unmount } = renderHook(() => useRealtimeBridge(channel.subscribe), { wrapper, reactStrictMode: true });
    // StrictMode mounted, unmounted and mounted again: exactly one listener is left.
    expect(channel.subscribe.mock.calls.length).toBeGreaterThan(1);
    expect(channel.size).toBe(1);

    channel.publish({ type: "git-change" });
    expect(invalidate).toHaveBeenCalledTimes(1);

    unmount();
    expect(channel.size).toBe(0);
  });
});
