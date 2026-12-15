import { describe, expect, it } from "vitest";
import { TodoAuthError, todoistProvider } from "../provider.js";

const KEY = "secret-todoist-key-123";
const BASE = "https://api.todoist.com/api/v1";

interface Call {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: unknown;
}

type Route = (call: Call) => { status?: number; json?: unknown };

function fakeFetch(route: Route): { fetchImpl: typeof fetch; calls: Call[] } {
  const calls: Call[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const call: Call = {
      method: init?.method ?? "GET",
      url: String(input),
      headers: Object.fromEntries(new Headers(init?.headers).entries()),
      body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
    };
    calls.push(call);
    const { status = 200, json } = route(call);
    return new Response(json === undefined ? null : JSON.stringify(json), {
      status,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  return { fetchImpl, calls };
}

const page = (results: unknown[], next_cursor: string | null = null) => ({ results, next_cursor });

describe("todoistProvider", () => {
  it("sends the bearer key and keeps it out of errors", async () => {
    const ok = fakeFetch(() => ({ json: page([]) }));
    await todoistProvider(KEY, ok.fetchImpl).listSections("p1");
    expect(ok.calls[0].url.startsWith(`${BASE}/sections`)).toBe(true);
    expect(ok.calls[0].headers.authorization).toBe(`Bearer ${KEY}`);

    const bad = fakeFetch(() => ({ status: 500, json: { error: `bad ${KEY}` } }));
    const err = await todoistProvider(KEY, bad.fetchImpl).listSections("p1").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(TodoAuthError);
    expect((err as Error).message).toContain("500");
    expect((err as Error).message).not.toContain(KEY);

    const net = (async () => {
      throw new Error(`connect failed with ${KEY}`);
    }) as typeof fetch;
    const netErr = await todoistProvider(KEY, net).closeTask("t1").catch((e: unknown) => e);
    expect((netErr as Error).message).not.toContain(KEY);
  });

  it("maps 401 to TodoAuthError", async () => {
    const { fetchImpl } = fakeFetch(() => ({ status: 401 }));
    const err = await todoistProvider(KEY, fetchImpl).ensureProject("Pavilio").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(TodoAuthError);
    expect((err as Error).message).not.toContain(KEY);
  });

  it("ensureProject reuses an existing project", async () => {
    const { fetchImpl, calls } = fakeFetch(() => ({
      json: page([
        { id: "a", name: "Pavilio old" },
        { id: "b", name: "Pavilio" },
      ]),
    }));
    await expect(todoistProvider(KEY, fetchImpl).ensureProject("Pavilio")).resolves.toBe("b");
    expect(calls.filter((c) => c.method === "POST")).toHaveLength(0);
  });

  it("ensureProject creates a missing project with one POST", async () => {
    const { fetchImpl, calls } = fakeFetch((c) =>
      c.method === "POST" ? { json: { id: "new", name: "Pavilio" } } : { json: page([{ id: "a", name: "Other" }]) },
    );
    await expect(todoistProvider(KEY, fetchImpl).ensureProject("Pavilio")).resolves.toBe("new");
    const posts = calls.filter((c) => c.method === "POST");
    expect(posts).toHaveLength(1);
    expect(posts[0].url).toBe(`${BASE}/projects`);
    expect(posts[0].body).toEqual({ name: "Pavilio" });
  });

  it("matches project and section names exactly (case-sensitive)", async () => {
    const { fetchImpl, calls } = fakeFetch((c) => {
      if (c.method === "POST") return { json: { id: "created", name: (c.body as { name: string }).name } };
      return c.url.includes("/projects")
        ? { json: page([{ id: "lower", name: "pavilio" }]) }
        : { json: page([{ id: "upper", name: "Workspace" }]) };
    });
    const provider = todoistProvider(KEY, fetchImpl);
    await expect(provider.ensureProject("Pavilio")).resolves.toBe("created");
    await expect(provider.ensureSection("p1", "workspace")).resolves.toBe("created");
    expect(calls.filter((c) => c.method === "POST").map((c) => c.body)).toEqual([
      { name: "Pavilio" },
      { name: "workspace", project_id: "p1" },
    ]);
  });

  it("throws a plain Error with the status on a non-401 4xx", async () => {
    const { fetchImpl } = fakeFetch(() => ({ status: 404 }));
    const err = await todoistProvider(KEY, fetchImpl).closeTask("t1").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(TodoAuthError);
    expect((err as Error).message).toContain("404");
  });

  it("findProject looks a project up by exact name without creating it", async () => {
    const { fetchImpl, calls } = fakeFetch(() => ({ json: page([{ id: "a", name: "pavilio" }, { id: "b", name: "Pavilio" }]) }));
    const provider = todoistProvider(KEY, fetchImpl);
    await expect(provider.findProject("Pavilio")).resolves.toBe("b");
    await expect(provider.findProject("Missing")).resolves.toBeNull();
    expect(calls.filter((c) => c.method === "POST")).toHaveLength(0);
  });

  it("ensureSection creates a missing section once", async () => {
    const sections: { id: string; name: string }[] = [{ id: "s1", name: "pavilio" }];
    const { fetchImpl, calls } = fakeFetch((c) => {
      if (c.method === "POST" && c.url === `${BASE}/sections`) {
        const created = { id: "s2", name: (c.body as { name: string }).name };
        sections.push(created);
        return { json: created };
      }
      return { json: page([...sections]) };
    });
    const provider = todoistProvider(KEY, fetchImpl);
    await expect(provider.ensureSection("p1", "workspace")).resolves.toBe("s2");
    await expect(provider.ensureSection("p1", "workspace")).resolves.toBe("s2");
    const posts = calls.filter((c) => c.method === "POST");
    expect(posts).toHaveLength(1);
    expect(posts[0].body).toEqual({ name: "workspace", project_id: "p1" });
    expect(calls[0].url).toBe(`${BASE}/sections?project_id=p1`);
  });

  it("follows next_cursor across pages", async () => {
    const { fetchImpl, calls } = fakeFetch((c) => {
      const cursor = new URL(c.url).searchParams.get("cursor");
      return cursor === "c2"
        ? { json: page([{ id: "s2", name: "B" }]) }
        : { json: page([{ id: "s1", name: "A" }], "c2") };
    });
    await expect(todoistProvider(KEY, fetchImpl).listSections("p1")).resolves.toEqual([
      { id: "s1", name: "A" },
      { id: "s2", name: "B" },
    ]);
    expect(calls).toHaveLength(2);
  });

  it("maps priority, due flags and comment count", async () => {
    const now = () => new Date(2031, 2, 10, 12, 0, 0);
    const { fetchImpl, calls } = fakeFetch((c) => {
      const url = new URL(c.url);
      if (url.pathname.endsWith("/sections")) {
        return { json: page([{ id: "s1", name: "workspace" }, { id: "s2", name: "pavilio" }]) };
      }
      if (url.searchParams.get("section_id") === "s1") {
        return {
          json: page([
            { id: "t1", content: "[pavilio] A", description: "d", priority: 4, due: { date: "2031-03-09" }, note_count: 2, section_id: "s1" },
            { id: "t2", content: "[pavilio] B", description: "", priority: 1, due: { date: "2031-03-10T09:00:00" }, section_id: "s1" },
          ]),
        };
      }
      return {
        json: page([{ id: "t3", content: "C", priority: 3, due: { date: "2031-03-15" }, note_count: 0, section_id: "s2" }]),
      };
    });
    const tasks = await todoistProvider(KEY, fetchImpl, now).listTasks("p1", ["s1", "s2"]);
    expect(tasks.map((t) => t.id)).toEqual(["t1", "t2", "t3"]);
    expect(tasks[0]).toEqual({
      id: "t1",
      title: "[pavilio] A",
      description: "d",
      due: { date: "2031-03-09", isOverdue: true, isToday: false },
      priority: 1,
      commentCount: 2,
      section: "workspace",
      url: "https://app.todoist.com/app/task/t1",
    });
    expect(tasks[1].priority).toBe(4);
    expect(tasks[1].commentCount).toBe(0);
    expect(tasks[1].due).toEqual({ date: "2031-03-10T09:00:00", isOverdue: false, isToday: true });
    expect(tasks[2].priority).toBe(2);
    expect(tasks[2].section).toBe("pavilio");
    expect(tasks[2].due).toEqual({ date: "2031-03-15", isOverdue: false, isToday: false });
    const taskCall = calls.find((c) => c.url.includes("/tasks?"));
    expect(new URL(taskCall!.url).searchParams.get("project_id")).toBe("p1");
  });

  it("closeTask posts to the close endpoint", async () => {
    const { fetchImpl, calls } = fakeFetch(() => ({ status: 204 }));
    await todoistProvider(KEY, fetchImpl).closeTask("t 1");
    expect(calls).toHaveLength(1);
    expect(calls[0].method).toBe("POST");
    expect(calls[0].url).toBe(`${BASE}/tasks/t%201/close`);
  });

  it("listComments maps author, time and content", async () => {
    const { fetchImpl, calls } = fakeFetch(() => ({
      json: page([
        { id: "c1", content: "first", posted_at: "2026-12-14T10:00:00Z", posted_uid: "u1" },
        { id: "c2", content: "second", posted_at: "2026-12-15T10:00:00Z" },
      ]),
    }));
    await expect(todoistProvider(KEY, fetchImpl).listComments("t1")).resolves.toEqual([
      { author: "u1", postedAt: "2026-12-14T10:00:00Z", content: "first" },
      { postedAt: "2026-12-15T10:00:00Z", content: "second" },
    ]);
    expect(calls[0].url).toBe(`${BASE}/comments?task_id=t1`);
  });
});
