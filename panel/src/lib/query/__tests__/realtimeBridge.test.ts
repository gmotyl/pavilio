import { QueryClient, QueryObserver, type QueryKey } from "@tanstack/react-query";
import { renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { queryWrapper, testQueryClient } from "../../../test-support/queryWrapper";
import { filesQueries, gitQueries, projectsQueries, scriptsQueries } from "../keys";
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

/**
 * Let the bridge flush: it buffers the frames of one tick and applies them from a zero-delay
 * timer, so a timer queued after the publishes runs after that flush.
 */
function settle(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function bridged() {
  const client = seeded();
  const channel = fakeChannel();
  stop = startRealtimeBridge(client, channel.subscribe);
  return { client, channel };
}

describe("realtime bridge", () => {
  it("file-change invalidates the file, the index, the projects list and its project's detail and plans", async () => {
    // The watcher sends chokidar's absolute path; the AC's workspace-relative form must work too.
    for (const path of ["/srv/ws/projects/p/plans/x.md", "projects/p/plans/x.md"]) {
      const { client, channel } = bridged();
      channel.publish({ type: "file-change", event: "change", path });
      await settle();
      expect(invalidated(client), path).toEqual([
        ["projects", "list"],
        ["projects", "p", "detail"],
        ["projects", "p", "plans"],
        ["files", "index"],
        ["files", "read", "p/plans/x.md"],
      ]);
      stop?.();
    }
  });

  it("file-change under wiki invalidates only that project's wiki (plus list and detail)", async () => {
    const { client, channel } = bridged();
    channel.publish({ type: "file-change", event: "add", path: "/srv/ws/projects/p/wiki/concepts/a.md" });
    await settle();
    expect(invalidated(client)).toEqual([
      ["projects", "list"],
      ["projects", "p", "detail"],
      ["projects", "p", "wiki"],
      ["files", "index"],
    ]);
  });

  it.each([
    ["/srv/ws/projects/p/CONTEXT.md", "context"],
    ["/srv/ws/projects/p/CONTEXT-MAP.md", "context"],
    ["/srv/ws/projects/p/adr/0001-x.md", "context"],
    ["/srv/ws/projects/p/docs/adr/0002-y.md", "context"],
    ["/srv/ws/projects/p/specs/s.md", "context"],
    ["/srv/ws/projects/archived/p/CONTEXT.md", "context"],
    ["/srv/ws/projects/p/mockups/2026-12-17/a.html", "mockupsToday"],
  ])("file-change at %s invalidates only that project's %s (plus list and detail)", async (path, read) => {
    const { client, channel } = bridged();
    channel.publish({ type: "file-change", event: "change", path });
    await settle();
    expect(invalidated(client)).toEqual([
      ["projects", "list"],
      ["projects", "p", "detail"],
      ["projects", "p", read],
      ["files", "index"],
    ]);
  });

  it("a living OpenSpec spec under the plans root invalidates the project's plans and context", async () => {
    const { client, channel } = bridged();
    channel.publish({ type: "file-change", event: "change", path: "/srv/ws/projects/p/plans/openspec/specs/cap/spec.md" });
    await settle();
    expect(invalidated(client)).toEqual([
      ["projects", "list"],
      ["projects", "p", "detail"],
      ["projects", "p", "plans"],
      ["projects", "p", "context"],
      ["files", "index"],
    ]);
  });

  it("PROJECT.md change invalidates projects list and detail", async () => {
    const { client, channel } = bridged();
    channel.publish({ type: "file-change", event: "change", path: "/srv/ws/projects/p/PROJECT.md" });
    await settle();
    expect(invalidated(client)).toEqual([["projects", "list"], ["projects", "p", "detail"], ["files", "index"]]);
  });

  // The server derives the list and the detail from more than PROJECT.md (progress notes, wiki,
  // repos.json, _index.json, notes/, plans/), so any change inside a project refreshes both.
  it("a progress note invalidates the projects list and that project's detail, not another's", async () => {
    const { client, channel } = bridged();
    channel.publish({ type: "file-change", event: "add", path: "/srv/ws/projects/p/progress/x.md" });
    await settle();
    expect(invalidated(client)).toEqual([["projects", "list"], ["projects", "p", "detail"], ["files", "index"]]);
  });

  it("repos.json invalidates list, detail, plans and context of its project only", async () => {
    const { client, channel } = bridged();
    channel.publish({ type: "file-change", event: "change", path: "/srv/ws/projects/p/repos.json" });
    await settle();
    expect(invalidated(client)).toEqual([
      ["projects", "list"],
      ["projects", "p", "detail"],
      ["projects", "p", "plans"],
      ["projects", "p", "context"],
      ["files", "index"],
    ]);
  });

  it("a file read is matched by whole path segments", async () => {
    const client = new QueryClient();
    client.setQueryData(filesQueries.read("p/x.md").queryKey, { path: "p/x.md", absolutePath: "/srv/ws/projects/p/x.md", content: "" });
    const channel = fakeChannel();
    stop = startRealtimeBridge(client, channel.subscribe);
    channel.publish({ type: "file-change", event: "change", path: "/srv/ws/projects/pp/x.md" });
    await settle();
    expect(client.getQueryState(filesQueries.read("p/x.md").queryKey)?.isInvalidated).toBe(false);
    channel.publish({ type: "file-change", event: "change", path: "/srv/ws/projects/p/x.md" });
    await settle();
    expect(client.getQueryState(filesQueries.read("p/x.md").queryKey)?.isInvalidated).toBe(true);
  });

  it("a file read is matched by its raw path, special characters included", async () => {
    const { queryKey } = filesQueries.read("p/notes/a #1.md");
    const client = new QueryClient();
    client.setQueryData(queryKey, { path: "p/notes/a #1.md", absolutePath: "/srv/ws/projects/p/notes/a #1.md", content: "" });
    const channel = fakeChannel();
    stop = startRealtimeBridge(client, channel.subscribe);
    channel.publish({ type: "file-change", event: "change", path: "/srv/ws/projects/p/notes/a #1.md" });
    await settle();
    expect(client.getQueryState(queryKey)?.isInvalidated).toBe(true);
  });

  it("a plan or context file read is matched by its whole absolute path", async () => {
    const abs = "/srv/ws/projects/p/plans/openspec/changes/x/design.md";
    const keys = [projectsQueries.planFile("p", abs).queryKey, projectsQueries.contextFile("p", abs).queryKey];
    const client = new QueryClient();
    for (const key of keys) client.setQueryData(key, { absolutePath: abs, content: "" });
    const channel = fakeChannel();
    stop = startRealtimeBridge(client, channel.subscribe);
    // A sibling file, or the same name under another root, leaves the read alone.
    channel.publish({ type: "file-change", event: "change", path: "/srv/ws/projects/p/plans/openspec/changes/x/tasks.md" });
    channel.publish({ type: "file-change", event: "change", path: "/other/srv/ws/projects/p/plans/openspec/changes/x/design.md" });
    await settle();
    for (const key of keys) expect(client.getQueryState(key)?.isInvalidated).toBe(false);
    channel.publish({ type: "file-change", event: "change", path: abs });
    await settle();
    for (const key of keys) expect(client.getQueryState(key)?.isInvalidated).toBe(true);
  });

  it("a plan or context file keyed with backslashes matches the normalised frame path", async () => {
    // A Windows server lists `C:\…` paths; the frame path is normalised to `/`, so the key must be too.
    const abs = "C:\\ws\\projects\\p\\plans\\x\\design.md";
    const keys = [projectsQueries.planFile("p", abs).queryKey, projectsQueries.contextFile("p", abs).queryKey];
    const client = new QueryClient();
    for (const key of keys) client.setQueryData(key, { absolutePath: abs, content: "" });
    const channel = fakeChannel();
    stop = startRealtimeBridge(client, channel.subscribe);
    channel.publish({ type: "file-change", event: "change", path: "C:\\ws\\projects\\p\\plans\\x\\tasks.md" });
    await settle();
    for (const key of keys) expect(client.getQueryState(key)?.isInvalidated).toBe(false);
    channel.publish({ type: "file-change", event: "change", path: abs });
    await settle();
    for (const key of keys) expect(client.getQueryState(key)?.isInvalidated).toBe(true);
  });

  it("projects-change invalidates projects reads", async () => {
    const { client, channel } = bridged();
    channel.publish({ type: "projects-change" });
    await settle();
    expect(invalidated(client)).toEqual(SEEDED.filter((key) => key[0] === "projects"));
  });

  it("git-change invalidates every git read", async () => {
    const { client, channel } = bridged();
    channel.publish({ type: "git-change" });
    await settle();
    expect(invalidated(client)).toEqual([["git", "repo-a", "status"], ["git", "repo-b", "log"]]);
  });

  it("git-change and a reconnect never refetch an observed read pinned to a SHA", async () => {
    const sha = "a".repeat(40);
    const pinned = [
      gitQueries.tree("repo-a", sha),
      gitQueries.changed("repo-a", sha, sha),
      gitQueries.diff("repo-a", sha, "x.ts"),
      gitQueries.diffRef("repo-a", sha, sha, "x.ts"),
      gitQueries.file("repo-a", sha, "x.ts"),
      gitQueries.commitFiles("repo-a", sha),
    ];
    for (const frame of [{ type: "git-change" }, { type: "realtime-reconnect" }]) {
      const client = testQueryClient();
      const channel = fakeChannel();
      stop = startRealtimeBridge(client, channel.subscribe);
      const fetched: string[] = [];
      const observe = (options: { queryKey: QueryKey; staleTime?: unknown }) => {
        const name = String(options.queryKey[2]);
        const observer = new QueryObserver(client, {
          ...(options as object),
          queryKey: options.queryKey,
          queryFn: async () => (fetched.push(name), name),
        });
        return observer.subscribe(() => {});
      };
      // A ref is not a SHA: what it points at moves, so it is a timed read the frame refetches.
      const unsubscribe = [...pinned, gitQueries.resolve("repo-a", "HEAD")].map(observe);
      await vi.waitFor(() => expect(fetched).toHaveLength(pinned.length + 1));
      fetched.length = 0;

      channel.publish(frame);
      await settle();
      await vi.waitFor(() => expect(fetched, frame.type).toEqual(["resolve"]));
      unsubscribe.forEach((u) => u());
      stop?.();
    }
  });

  it("reconnect invalidates everything", async () => {
    for (const frame of [{ type: "file-change", event: "reconnect", path: "" }, { type: "realtime-reconnect" }]) {
      const { client, channel } = bridged();
      channel.publish(frame);
      await settle();
      expect(invalidated(client), frame.type).toEqual(SEEDED);
      stop?.();
    }
  });

  it("ignores frames it has no reads for", async () => {
    const { client, channel } = bridged();
    channel.publish({ type: "agent-change" });
    channel.publish({ type: "file-change", event: "change" });
    await settle();
    expect(invalidated(client)).toEqual([]);
  });

  it("batched frames are all applied", async () => {
    const { client, channel } = bridged();
    // Two frames in one tick: a hook reading `useWebSocket` would see only the second.
    channel.publish({ type: "file-change", event: "change", path: "/srv/ws/projects/p/wiki/a.md" });
    channel.publish({ type: "git-change" });
    await settle();
    expect(invalidated(client)).toEqual([
      ["projects", "list"],
      ["projects", "p", "detail"],
      ["projects", "p", "wiki"],
      ["files", "index"],
      ["git", "repo-a", "status"],
      ["git", "repo-b", "log"],
    ]);
  });

  it("stops applying frames once stopped", async () => {
    const { client, channel } = bridged();
    stop?.();
    stop = undefined;
    expect(channel.size).toBe(0);
    channel.publish({ type: "git-change" });
    await settle();
    expect(invalidated(client)).toEqual([]);
  });

  it("stop cancels a flush already pending", async () => {
    const { client, channel } = bridged();
    channel.publish({ type: "git-change" });
    // Spied after the publish: stop must drop the pending flush itself, not just empty its batch,
    // so the timer never reaches the client at all.
    const invalidate = vi.spyOn(client, "invalidateQueries");
    stop?.();
    stop = undefined;
    await settle();
    expect(invalidate).not.toHaveBeenCalled();
    expect(invalidated(client)).toEqual([]);
  });

  // Covers a burst published within a single task. A real watcher burst spans several tasks (one
  // websocket message each), so the zero-delay flush coalesces it only partially — about as much
  // as React's batching did for the hooks' own `file-change` effects before the bridge.
  it("a burst of file-change frames within one task refetches the active index once", async () => {
    const client = testQueryClient();
    const queryFn = vi.fn(async () => []);
    const observer = new QueryObserver(client, { queryKey: filesQueries.index().queryKey, queryFn });
    const unsubscribe = observer.subscribe(() => {});
    await vi.waitFor(() => expect(observer.getCurrentResult().isSuccess).toBe(true));
    queryFn.mockClear();

    const channel = fakeChannel();
    stop = startRealtimeBridge(client, channel.subscribe);
    for (let i = 0; i < 20; i++) {
      channel.publish({ type: "file-change", event: "change", path: `/srv/ws/projects/p/notes/${i}.md` });
    }
    await settle();
    await vi.waitFor(() => expect(observer.getCurrentResult().isFetching).toBe(false));
    expect(queryFn).toHaveBeenCalledTimes(1);
    unsubscribe();
  });

  // The watcher covers only the projects root, so no frame names a skills or command file; any
  // file change is the cue the sidebar's listings refresh on (RightSidebar stays mounted).
  it("a file-change refetches the active skills listing", async () => {
    const client = testQueryClient();
    const queryFn = vi.fn(async () => []);
    const observer = new QueryObserver(client, { queryKey: filesQueries.listing("skills").queryKey, queryFn });
    const unsubscribe = observer.subscribe(() => {});
    await vi.waitFor(() => expect(observer.getCurrentResult().isSuccess).toBe(true));
    queryFn.mockClear();

    const channel = fakeChannel();
    stop = startRealtimeBridge(client, channel.subscribe);
    channel.publish({ type: "file-change", event: "change", path: "/srv/ws/projects/p/notes/a.md" });
    await settle();
    await vi.waitFor(() => expect(observer.getCurrentResult().isFetching).toBe(false));
    expect(queryFn).toHaveBeenCalledTimes(1);
    unsubscribe();
  });

  it("a reconnect pair refetches each active query once", async () => {
    const client = testQueryClient();
    const indexFn = vi.fn(async () => []);
    const listFn = vi.fn(async () => []);
    const observers = [
      new QueryObserver(client, { queryKey: filesQueries.index().queryKey, queryFn: indexFn }),
      new QueryObserver(client, { queryKey: projectsQueries.list().queryKey, queryFn: listFn }),
    ];
    const unsubscribes = observers.map((o) => o.subscribe(() => {}));
    await vi.waitFor(() => expect(observers.every((o) => o.getCurrentResult().isSuccess)).toBe(true));
    indexFn.mockClear();
    listFn.mockClear();

    const channel = fakeChannel();
    stop = startRealtimeBridge(client, channel.subscribe);
    // What the channel's onopen publishes after a reconnect.
    channel.publish({ type: "realtime-reconnect" });
    channel.publish({ type: "file-change", event: "reconnect", path: "" });
    await settle();
    await vi.waitFor(() => expect(observers.every((o) => !o.getCurrentResult().isFetching)).toBe(true));
    expect(indexFn).toHaveBeenCalledTimes(1);
    expect(listFn).toHaveBeenCalledTimes(1);
    for (const u of unsubscribes) u();
  });

  /**
   * An active push-fresh read of `p/wiki/a.md` whose first fetch is held open: the first call
   * resolves only when the test says so, with the content as it was before the change.
   */
  function firstLoadInFlight() {
    const client = testQueryClient();
    let releaseFirst!: (content: string) => void;
    const queryFn = vi
      .fn<() => Promise<string>>()
      .mockImplementationOnce(() => new Promise<string>((resolve) => (releaseFirst = resolve)))
      .mockImplementation(async () => "new");
    const observer = new QueryObserver(client, {
      queryKey: filesQueries.read("p/wiki/a.md").queryKey,
      queryFn,
      staleTime: Infinity,
    });
    const unsubscribe = observer.subscribe(() => {});
    const channel = fakeChannel();
    stop = startRealtimeBridge(client, channel.subscribe);
    return { client, queryFn, observer, unsubscribe, channel, release: (content: string) => releaseFirst(content) };
  }

  // TanStack does not restart a first fetch on invalidation (there is no data to keep), so its
  // pre-change response would otherwise settle as fresh and stay until another frame.
  it("a frame during a first load refetches after it settles", async () => {
    const { queryFn, observer, unsubscribe, channel, release } = firstLoadInFlight();
    expect(queryFn).toHaveBeenCalledTimes(1);
    channel.publish({ type: "file-change", event: "change", path: "/srv/ws/projects/p/wiki/a.md" });
    await settle();
    release("old");
    await vi.waitFor(() => expect(queryFn).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(observer.getCurrentResult().data).toBe("new"));
    expect(observer.getCurrentResult().isFetching).toBe(false);
    expect(queryFn).toHaveBeenCalledTimes(2);
    unsubscribe();
  });

  it("a reconnect during a first load refetches after it settles", async () => {
    const { queryFn, observer, unsubscribe, channel, release } = firstLoadInFlight();
    channel.publish({ type: "realtime-reconnect" });
    await settle();
    release("old");
    await vi.waitFor(() => expect(observer.getCurrentResult().data).toBe("new"));
    expect(queryFn).toHaveBeenCalledTimes(2);
    unsubscribe();
  });

  // A watcher burst can span several ticks: each flush sees the same first load, and one
  // follow-up per flush would restart the refetch the previous one started.
  it("frames over several ticks during a first load queue one follow-up", async () => {
    const { queryFn, observer, unsubscribe, channel, release } = firstLoadInFlight();
    for (let tick = 0; tick < 3; tick++) {
      channel.publish({ type: "file-change", event: "change", path: "/srv/ws/projects/p/wiki/a.md" });
      await settle();
    }
    release("old");
    await vi.waitFor(() => expect(observer.getCurrentResult().data).toBe("new"));
    await vi.waitFor(() => expect(observer.getCurrentResult().isFetching).toBe(false));
    await settle();
    expect(queryFn).toHaveBeenCalledTimes(2);
    expect(observer.getCurrentResult().data).toBe("new");
    unsubscribe();
  });

  it("stop before a first load settles queues no follow-up", async () => {
    const { client, queryFn, observer, unsubscribe, channel, release } = firstLoadInFlight();
    channel.publish({ type: "file-change", event: "change", path: "/srv/ws/projects/p/wiki/a.md" });
    await settle();
    const invalidate = vi.spyOn(client, "invalidateQueries");
    stop?.();
    stop = undefined;
    release("old");
    await vi.waitFor(() => expect(observer.getCurrentResult().data).toBe("old"));
    await settle();
    expect(invalidate).not.toHaveBeenCalled();
    expect(queryFn).toHaveBeenCalledTimes(1);
    unsubscribe();
  });

  it("a StrictMode double mount applies each frame once", async () => {
    const channel = fakeChannel();
    const { client, wrapper } = queryWrapper(testQueryClient());
    const invalidate = vi.spyOn(client, "invalidateQueries");

    const { unmount } = renderHook(() => useRealtimeBridge(channel.subscribe), { wrapper, reactStrictMode: true });
    // StrictMode mounted, unmounted and mounted again: exactly one listener is left.
    expect(channel.subscribe.mock.calls.length).toBeGreaterThan(1);
    expect(channel.size).toBe(1);

    channel.publish({ type: "git-change" });
    await settle();
    expect(invalidate).toHaveBeenCalledTimes(1);

    unmount();
    expect(channel.size).toBe(0);
  });
});
