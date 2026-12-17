import { QueryClient, type QueryKey } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { projectsApi } from "../../api/projects";
import { filesQueries, LINKED_REPO_FRESH_MS, projectsQueries, PUSH_FRESH, scriptsQueries } from "../keys";
import { queryDefaults } from "../queryClient";

const fetchMock = vi.fn();

beforeEach(() => {
  fetchMock.mockReset();
  // A fresh Response per call: a body can be read only once.
  fetchMock.mockImplementation(async () => new Response("null", { status: 200 }));
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** Whether `prefix` is a prefix of `key`, the way `invalidateQueries({ queryKey })` matches. */
function isPrefix(prefix: QueryKey, key: QueryKey): boolean {
  return prefix.length <= key.length && prefix.every((part, i) => Object.is(part, key[i]));
}

describe("query key factory", () => {
  it("push-fresh queries never go stale on their own", () => {
    const builders = [
      projectsQueries.list(),
      projectsQueries.detail("p"),
      projectsQueries.wiki("p"),
      projectsQueries.mockupsToday("p"),
      projectsQueries.planFile("p", "/ws/projects/p/plans/a.md"),
      projectsQueries.contextFile("p", "/ws/projects/p/CONTEXT.md"),
      filesQueries.index(),
      filesQueries.read("p/a.md"),
    ];
    for (const options of builders) expect(options.staleTime, String(options.queryKey)).toBe(PUSH_FRESH.staleTime);
    expect(PUSH_FRESH.staleTime).toBe(Infinity);
  });

  it("plans and context listings are push-fresh for the project's own sources, timed once a linked repo is listed", () => {
    const own = { sources: [{ id: "project" }, { id: "project:archived" }, { id: "openspec:project" }] };
    const linked = [{ id: "repo:storefront" }, { id: "openspec:repo:storefront" }, { id: "openspec:repo:storefront@/wt" }];
    for (const options of [projectsQueries.plans("p"), projectsQueries.context("p")]) {
      const staleTime = options.staleTime as (query: { state: { data: unknown } }) => number;
      expect(staleTime({ state: { data: undefined } })).toBe(Infinity);
      expect(staleTime({ state: { data: own } })).toBe(Infinity);
      for (const source of linked) {
        expect(staleTime({ state: { data: { sources: [...own.sources, source] } } })).toBe(LINKED_REPO_FRESH_MS);
      }
    }
    expect(LINKED_REPO_FRESH_MS).toBe(30_000);
  });

  it("a plans tree reading a linked repo it lists nothing from yet is timed", () => {
    const staleTime = projectsQueries.plans("p").staleTime as (query: { state: { data: unknown } }) => number;
    const own = [{ id: "project" }, { id: "openspec:project" }];
    expect(staleTime({ state: { data: { sources: own, readsLinkedRepos: true } } })).toBe(LINKED_REPO_FRESH_MS);
    expect(staleTime({ state: { data: { sources: own, readsLinkedRepos: false } } })).toBe(Infinity);
  });

  it("a plan or context file read is timed only when it lies in a linked repo", () => {
    expect(projectsQueries.planFile("p", "/r/x/tasks.md", true).staleTime).toBe(LINKED_REPO_FRESH_MS);
    expect(projectsQueries.contextFile("p", "/r/x/CONTEXT.md", true).staleTime).toBe(LINKED_REPO_FRESH_MS);
    // Same key either way: the flag changes freshness, not the cache entry.
    expect(projectsQueries.planFile("p", "/r/x/tasks.md", true).queryKey).toEqual(
      projectsQueries.planFile("p", "/r/x/tasks.md").queryKey,
    );
  });

  it("scripts is a timed read: no frame names scripts.json, so it takes the client default staleTime", () => {
    const client = new QueryClient({ defaultOptions: queryDefaults });
    const resolved = client.defaultQueryOptions(scriptsQueries.list());
    expect(resolved.staleTime).not.toBe(Infinity);
    expect(resolved.staleTime).toBe(30_000);
  });

  it("project keys keep projects apart", () => {
    for (const read of ["detail", "plans", "context", "wiki", "mockupsToday"] as const) {
      const a = projectsQueries[read]("a").queryKey;
      const b = projectsQueries[read]("b").queryKey;
      expect(a).not.toEqual(b);
      expect(isPrefix(a, b)).toBe(false);
      expect(isPrefix(b, a)).toBe(false);
      // Every project read sits under its domain, so the bridge can invalidate by prefix.
      expect(isPrefix(["projects", "a"], a)).toBe(true);
    }
    expect(projectsQueries.plans("a").queryKey).toEqual(["projects", "a", "plans"]);
    expect(projectsQueries.list().queryKey).toEqual(["projects", "list"]);
  });

  it("files.read fetches /api/files/read/<path> with the query signal", async () => {
    const body = { path: "p/plans/a.md", absolutePath: "/ws/projects/p/plans/a.md", content: "# Title" };
    fetchMock.mockImplementation(async () => new Response(JSON.stringify(body), { status: 200 }));
    const options = filesQueries.read("p/plans/a.md");
    expect(options.queryKey).toEqual(["files", "read", "p/plans/a.md"]);

    const client = new QueryClient();
    const read = await client.fetchQuery(options);

    expect(read).toEqual(body);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/api/files/read/p/plans/a.md");
    expect(init.signal).toBeInstanceOf(AbortSignal);

    // The signal handed to `fetch` is the query's own: cancelling the query aborts the request.
    fetchMock.mockImplementation(() => new Promise(() => {}));
    const pending = client.fetchQuery({ ...filesQueries.read("p/b.md") }).catch(() => undefined);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    const signal: AbortSignal = fetchMock.mock.calls[1][1].signal;
    await client.cancelQueries({ queryKey: ["files", "read", "p/b.md"] });
    expect(signal.aborted).toBe(true);
    await pending;
  });

  it("a files.read variant gets its own key under the plain read's and sends its query", async () => {
    const plain = filesQueries.read("p/m/x.png").queryKey;
    const meta = filesQueries.read("p/m/x.png", "meta=1").queryKey;
    expect(meta).toEqual(["files", "read", "p/m/x.png", "meta=1"]);
    expect(isPrefix(plain, meta)).toBe(true);

    await new QueryClient().fetchQuery(filesQueries.read("p/m/x.png", "meta=1"));
    expect(fetchMock.mock.calls[0][0]).toBe("/api/files/read/p/m/x.png?meta=1");
  });

  it("projects.mockupsToday passes the query signal to projectsApi.mockupsToday", async () => {
    const today = vi.spyOn(projectsApi, "mockupsToday").mockResolvedValue({ date: "2026-12-17" });
    const client = new QueryClient();

    await expect(client.fetchQuery(projectsQueries.mockupsToday("p"))).resolves.toEqual({ date: "2026-12-17" });

    expect(today).toHaveBeenCalledTimes(1);
    const [name, init] = today.mock.calls[0];
    expect(name).toBe("p");
    expect(init?.signal).toBeInstanceOf(AbortSignal);
  });

  /** A one-file read's key, and a fetch of it through `client`, for `abs` in project `p`. */
  type OneFile = (abs: string) => { key: QueryKey; fetch: (client: QueryClient) => Promise<unknown> };
  it.each<[string, string, OneFile]>([
    [
      "planFile",
      "plans/read",
      (abs) => ({ key: projectsQueries.planFile("p", abs).queryKey, fetch: (c) => c.fetchQuery(projectsQueries.planFile("p", abs)) }),
    ],
    [
      "contextFile",
      "context/read",
      (abs) => ({ key: projectsQueries.contextFile("p", abs).queryKey, fetch: (c) => c.fetchQuery(projectsQueries.contextFile("p", abs)) }),
    ],
  ])("projects.%s reads one file by absolute path with the query signal", async (read, route, oneFile) => {
    const abs = "/ws/projects/p/a b.md";
    fetchMock.mockImplementation(async () => new Response(JSON.stringify({ content: "# A" }), { status: 200 }));
    const { key, fetch } = oneFile(abs);
    expect(key).toEqual(["projects", "p", read, abs]);
    // Not under the listing's key, so invalidating a listing by prefix leaves the open file alone.
    expect(isPrefix(projectsQueries.plans("p").queryKey, key)).toBe(false);
    expect(isPrefix(projectsQueries.context("p").queryKey, key)).toBe(false);

    await expect(fetch(new QueryClient())).resolves.toEqual({ content: "# A" });

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`/api/projects/p/${route}?path=${encodeURIComponent(abs)}`);
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it.each<[string, (client: QueryClient) => Promise<unknown>, string]>([
    ["files.index", (client) => client.fetchQuery(filesQueries.index()), "/api/files/index"],
    ["scripts.list", (client) => client.fetchQuery(scriptsQueries.list()), "/api/scripts"],
  ])("%s fetches its URL with the query signal", async (_name, fetchRead, url) => {
    fetchMock.mockImplementation(async () => new Response("[]", { status: 200 }));

    await fetchRead(new QueryClient());

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [calledUrl, init] = fetchMock.mock.calls[0];
    expect(calledUrl).toBe(url);
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it("projects.list calls projectsApi.list", async () => {
    const list = vi.spyOn(projectsApi, "list").mockResolvedValue([]);
    const client = new QueryClient();

    await expect(client.fetchQuery(projectsQueries.list())).resolves.toEqual([]);

    // Asserted so a spy that was never reached cannot pass silently.
    expect(list).toHaveBeenCalledTimes(1);
  });

  it("files.listing retries a 503 after 2 s, as the file index does", async () => {
    vi.useFakeTimers();
    try {
      fetchMock
        .mockImplementationOnce(async () => new Response("{}", { status: 503 }))
        .mockImplementationOnce(async () => new Response("[]", { status: 200 }));
      // The production defaults: the listing's own retry policy must win over them.
      const client = new QueryClient({ defaultOptions: queryDefaults });

      const listing = client.fetchQuery(filesQueries.listing("skills"));
      await vi.advanceTimersByTimeAsync(1_999);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      await expect(listing).resolves.toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });
});
