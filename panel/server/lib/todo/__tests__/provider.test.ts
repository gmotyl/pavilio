import { describe, expect, it } from "vitest";
import { IN_PROGRESS_LABEL, TodoAuthError, compareTodos, todoistProvider, type RawTodoTask, type TodoTask } from "../provider.js";

const KEY = "secret-todoist-key-123";
const BASE = "https://api.todoist.com/api/v1";

interface Call {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: unknown;
}

/** A JSON body parsed; a form body kept as its encoded string. */
function parseBody(init?: RequestInit): unknown {
  if (typeof init?.body !== "string") return undefined;
  const type = new Headers(init.headers).get("content-type") ?? "";
  return type.includes("application/json") ? JSON.parse(init.body) : init.body;
}

type Route = (call: Call) => { status?: number; json?: unknown };

function fakeFetch(route: Route): { fetchImpl: typeof fetch; calls: Call[] } {
  const calls: Call[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const call: Call = {
      method: init?.method ?? "GET",
      url: String(input),
      headers: Object.fromEntries(new Headers(init?.headers).entries()),
      body: parseBody(init),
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

  it("maps priority, due flags, due time, labels and comment count", async () => {
    const now = () => new Date(2031, 2, 10, 12, 0, 0);
    const { fetchImpl, calls } = fakeFetch((c) => {
      const url = new URL(c.url);
      if (url.pathname.endsWith("/sections")) {
        return { json: page([{ id: "s1", name: "workspace" }, { id: "s2", name: "pavilio" }]) };
      }
      if (url.pathname.endsWith("/labels")) {
        return { json: page([{ id: "l1", name: "important", color: "red" }]) };
      }
      if (url.pathname.endsWith("/sync")) {
        return { json: { notes: [{ id: "n1", item_id: "t1" }, { id: "n2", item_id: "t1" }] } };
      }
      if (url.searchParams.get("section_id") === "s1") {
        return {
          json: page([
            { id: "t1", content: "[pavilio] A", description: "d", priority: 4, due: { date: "2031-03-09" }, note_count: 2, section_id: "s1", labels: ["important", "next"] },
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
      recurring: false,
      priority: 1,
      commentCount: 2,
      section: "workspace",
      labels: [{ name: "important", color: "#db4035" }, { name: "next" }],
      url: "https://app.todoist.com/app/task/t1",
    });
    expect(tasks[1].priority).toBe(4);
    expect(tasks[1].commentCount).toBe(0);
    // A floating datetime keeps its written time.
    expect(tasks[1].due).toEqual({ date: "2031-03-10T09:00:00", time: "09:00", isOverdue: false, isToday: true });
    // A task without labels maps to an empty list.
    expect(tasks[1].labels).toEqual([]);
    expect(tasks[2].priority).toBe(2);
    expect(tasks[2].section).toBe("pavilio");
    expect(tasks[2].due).toEqual({ date: "2031-03-15", isOverdue: false, isToday: false });
    const taskCall = calls.find((c) => c.url.includes("/tasks?"));
    expect(new URL(taskCall!.url).searchParams.get("project_id")).toBe("p1");
  });

  /** Sections s1, tasks per the given list, and a sync answer for the notes request. */
  const syncRoute = (tasks: unknown[], sync: { status?: number; json?: unknown }) =>
    fakeFetch((c) => {
      const url = new URL(c.url);
      if (url.pathname.endsWith("/sections")) return { json: page([{ id: "s1", name: "workspace" }]) };
      if (url.pathname.endsWith("/sync")) return sync;
      return { json: page(tasks) };
    });

  it("listTasks counts comments from one sync notes request", async () => {
    const { fetchImpl, calls } = syncRoute(
      [
        { id: "t1", content: "A", section_id: "s1", note_count: 9 },
        { id: "t2", content: "B", section_id: "s1", note_count: 9 },
        { id: "t3", content: "C", section_id: "s1" },
      ],
      {
        json: {
          notes: [
            { id: "n1", item_id: "t1", is_deleted: false },
            { id: "n2", item_id: "t2" },
            { id: "n3", item_id: "t1" },
            { id: "n4", item_id: "elsewhere" },
          ],
        },
      },
    );
    const tasks = await todoistProvider(KEY, fetchImpl).listTasks("p1", ["s1"]);
    // note_count is ignored; counts come from the sync notes.
    expect(tasks.map((t) => [t.id, t.commentCount])).toEqual([
      ["t1", 2],
      ["t2", 1],
      ["t3", 0],
    ]);
    const syncs = calls.filter((c) => new URL(c.url).pathname.endsWith("/sync"));
    expect(syncs).toHaveLength(1);
    expect(syncs[0].method).toBe("POST");
    expect(syncs[0].url).toBe(`${BASE}/sync`);
    expect(syncs[0].headers.authorization).toBe(`Bearer ${KEY}`);
    const form = new URLSearchParams(syncs[0].body as string);
    expect(form.get("sync_token")).toBe("*");
    expect(JSON.parse(form.get("resource_types")!)).toEqual(["notes"]);
  });

  it("deleted notes are not counted", async () => {
    const { fetchImpl } = syncRoute([{ id: "t1", content: "A", section_id: "s1" }], {
      json: {
        notes: [
          { id: "n1", item_id: "t1", is_deleted: true },
          { id: "n2", item_id: "t1", is_deleted: false },
        ],
      },
    });
    const tasks = await todoistProvider(KEY, fetchImpl).listTasks("p1", ["s1"]);
    expect(tasks[0].commentCount).toBe(1);
  });

  it("a failed sync leaves counts at zero and still lists tasks", async () => {
    const tasks = [
      { id: "t1", content: "A", section_id: "s1", note_count: 3 },
      { id: "t2", content: "B", section_id: "s1" },
    ];
    const failed = syncRoute(tasks, { status: 500 });
    const listed = await todoistProvider(KEY, failed.fetchImpl).listTasks("p1", ["s1"]);
    expect(listed.map((t) => [t.id, t.commentCount])).toEqual([
      ["t1", 0],
      ["t2", 0],
    ]);

    // A malformed answer is a failure too.
    const odd = syncRoute(tasks, { json: { notes: "nope" } });
    const oddListed = await todoistProvider(KEY, odd.fetchImpl).listTasks("p1", ["s1"]);
    expect(oddListed.map((t) => t.commentCount)).toEqual([0, 0]);

    // A 401 behaves like every other 401.
    const denied = syncRoute(tasks, { status: 401 });
    const err = await todoistProvider(KEY, denied.fetchImpl)
      .listTasks("p1", ["s1"])
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(TodoAuthError);
  });

  it("a recurring due sets recurring and keeps its string", async () => {
    const now = () => new Date(2031, 2, 10, 12, 0, 0);
    const { fetchImpl } = syncRoute(
      [
        { id: "t1", content: "A", section_id: "s1", due: { date: "2031-03-10", string: "every week", is_recurring: true } },
        { id: "t2", content: "B", section_id: "s1", due: { date: "2031-03-10", string: "today", is_recurring: false } },
      ],
      { json: { notes: [] } },
    );
    const tasks = await todoistProvider(KEY, fetchImpl, now).listTasks("p1", ["s1"]);
    expect(tasks[0].recurring).toBe(true);
    expect(tasks[0].due).toEqual({ date: "2031-03-10", string: "every week", isOverdue: false, isToday: true });
    expect(tasks[1].recurring).toBe(false);
    expect(tasks[1].due).toEqual({ date: "2031-03-10", isOverdue: false, isToday: true });
  });

  it("colours labels from personal labels in Todoist hex, once per provider", async () => {
    const { fetchImpl, calls } = fakeFetch((c) => {
      const url = new URL(c.url);
      if (url.pathname.endsWith("/sections")) return { json: page([{ id: "s1", name: "workspace" }]) };
      if (url.pathname.endsWith("/labels")) {
        return url.searchParams.get("cursor") === "n2"
          ? { json: page([{ id: "l3", name: "WnP", color: "orange" }]) }
          : { json: page([{ id: "l1", name: "MIT", color: "magenta" }, { id: "l2", name: "odd", color: "no_such" }], "n2") };
      }
      return { json: page([{ id: "t1", content: "A", section_id: "s1", labels: ["MIT", "WnP", "odd", "shared"] }]) };
    });
    const provider = todoistProvider(KEY, fetchImpl);
    const tasks = await provider.listTasks("p1", ["s1"]);
    expect(tasks[0].labels).toEqual([
      { name: "MIT", color: "#e05194" },
      { name: "WnP", color: "#ff9933" },
      // An unknown colour name and a shared label without a personal label stay uncoloured.
      { name: "odd" },
      { name: "shared" },
    ]);
    await provider.listTasks("p1", ["s1"]);
    expect(calls.filter((c) => new URL(c.url).pathname.endsWith("/labels"))).toHaveLength(2);
  });

  it("skips the labels lookup when no listed task has labels", async () => {
    const { fetchImpl, calls } = fakeFetch((c) =>
      new URL(c.url).pathname.endsWith("/sections")
        ? { json: page([{ id: "s1", name: "workspace" }]) }
        : { json: page([{ id: "t1", content: "A", section_id: "s1", labels: [] }, { id: "t2", content: "B", section_id: "s1" }]) },
    );
    const tasks = await todoistProvider(KEY, fetchImpl).listTasks("p1", ["s1"]);
    expect(tasks.map((t) => t.labels)).toEqual([[], []]);
    expect(calls.some((c) => c.url.includes("/labels"))).toBe(false);
  });

  it("keeps labels uncoloured when the labels lookup fails, but rejects a 401", async () => {
    const route = (labelsStatus: number) =>
      fakeFetch((c) => {
        const url = new URL(c.url);
        if (url.pathname.endsWith("/sections")) return { json: page([{ id: "s1", name: "workspace" }]) };
        if (url.pathname.endsWith("/labels")) return { status: labelsStatus };
        return { json: page([{ id: "t1", content: "A", section_id: "s1", labels: ["MIT"] }]) };
      });
    const forbidden = route(403);
    const tasks = await todoistProvider(KEY, forbidden.fetchImpl).listTasks("p1", ["s1"]);
    expect(tasks[0].labels).toEqual([{ name: "MIT" }]);
    expect(forbidden.calls.some((c) => c.url.includes("/labels"))).toBe(true);

    const denied = route(401);
    const err = await todoistProvider(KEY, denied.fetchImpl)
      .listTasks("p1", ["s1"])
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(TodoAuthError);
  });

  it("closeTask posts to the close endpoint", async () => {
    const { fetchImpl, calls } = fakeFetch(() => ({ status: 204 }));
    await todoistProvider(KEY, fetchImpl).closeTask("t 1");
    expect(calls).toHaveLength(1);
    expect(calls[0].method).toBe("POST");
    expect(calls[0].url).toBe(`${BASE}/tasks/t%201/close`);
  });

  it("listComments maps author names, time and content", async () => {
    const { fetchImpl, calls } = fakeFetch((c) => {
      const url = new URL(c.url);
      if (url.pathname.endsWith("/user")) return { json: { id: "u1", full_name: "Greg" } };
      if (url.pathname.endsWith("/projects/p1/collaborators")) {
        return url.searchParams.get("cursor") === "c2"
          ? { json: page([{ id: "u3", name: "Bob" }]) }
          : { json: page([{ id: "u2", name: "Ann" }], "c2") };
      }
      return {
        json: page([
          { id: "c1", content: "first", posted_at: "2026-12-14T10:00:00Z", posted_uid: "u1" },
          { id: "c2", content: "second", posted_at: "2026-12-15T10:00:00Z" },
          { id: "c3", content: "third", posted_at: "2026-12-15T11:00:00Z", posted_uid: "u2" },
          { id: "c4", content: "fourth", posted_at: "2026-12-15T12:00:00Z", posted_uid: "u3" },
          { id: "c5", content: "fifth", posted_at: "2026-12-15T13:00:00Z", posted_uid: "u9" },
        ]),
      };
    });
    const provider = todoistProvider(KEY, fetchImpl);
    const expected = [
      { author: "Greg", postedAt: "2026-12-14T10:00:00Z", content: "first" },
      { postedAt: "2026-12-15T10:00:00Z", content: "second" },
      { author: "Ann", postedAt: "2026-12-15T11:00:00Z", content: "third" },
      { author: "Bob", postedAt: "2026-12-15T12:00:00Z", content: "fourth" },
      // An unknown uid never shows as a bare id.
      { postedAt: "2026-12-15T13:00:00Z", content: "fifth" },
    ];
    await expect(provider.listComments("t1", "p1")).resolves.toEqual(expected);
    await expect(provider.listComments("t1", "p1")).resolves.toEqual(expected);
    expect(calls[0].url).toBe(`${BASE}/comments?task_id=t1`);
    // The user and the project's collaborators are fetched once per provider.
    expect(calls.filter((c) => new URL(c.url).pathname.endsWith("/user"))).toHaveLength(1);
    expect(calls.filter((c) => c.url.includes("/collaborators"))).toHaveLength(2); // two pages, once
  });

  it("listComments names only the user without a project or when collaborators fail", async () => {
    const comments = page([
      { id: "c1", content: "mine", posted_at: "2026-12-14T10:00:00Z", posted_uid: "u1" },
      { id: "c2", content: "theirs", posted_at: "2026-12-14T11:00:00Z", posted_uid: "u2" },
    ]);
    const { fetchImpl, calls } = fakeFetch((c) => {
      const url = new URL(c.url);
      if (url.pathname.endsWith("/user")) return { json: { id: "u1", full_name: "Greg" } };
      if (url.pathname.includes("/collaborators")) return { status: 403 };
      return { json: comments };
    });
    const expected = [
      { author: "Greg", postedAt: "2026-12-14T10:00:00Z", content: "mine" },
      { postedAt: "2026-12-14T11:00:00Z", content: "theirs" },
    ];
    await expect(todoistProvider(KEY, fetchImpl).listComments("t1")).resolves.toEqual(expected);
    expect(calls.some((c) => c.url.includes("/collaborators"))).toBe(false);
    await expect(todoistProvider(KEY, fetchImpl).listComments("t1", "p1")).resolves.toEqual(expected);
  });

  it("listComments skips the collaborators call when the user wrote every comment", async () => {
    const { fetchImpl, calls } = fakeFetch((c) =>
      new URL(c.url).pathname.endsWith("/user")
        ? { json: { id: "u1", full_name: "Greg" } }
        : { json: page([{ id: "c1", content: "mine", posted_at: "2026-12-14T10:00:00Z", posted_uid: "u1" }]) },
    );
    await todoistProvider(KEY, fetchImpl).listComments("t1", "p1");
    expect(calls.some((c) => c.url.includes("/collaborators"))).toBe(false);
  });

  it("listComments propagates a 401 from the user or collaborators lookup", async () => {
    const comments = page([
      { id: "c1", content: "theirs", posted_at: "2026-12-14T10:00:00Z", posted_uid: "u2" },
    ]);
    const userDenied = fakeFetch((c) =>
      new URL(c.url).pathname.endsWith("/user") ? { status: 401 } : { json: comments },
    );
    const userErr = await todoistProvider(KEY, userDenied.fetchImpl)
      .listComments("t1", "p1")
      .catch((e: unknown) => e);
    expect(userErr).toBeInstanceOf(TodoAuthError);

    const collaboratorsDenied = fakeFetch((c) => {
      const url = new URL(c.url);
      if (url.pathname.endsWith("/user")) return { json: { id: "u1", full_name: "Greg" } };
      if (url.pathname.includes("/collaborators")) return { status: 401 };
      return { json: comments };
    });
    const collabErr = await todoistProvider(KEY, collaboratorsDenied.fetchImpl)
      .listComments("t1", "p1")
      .catch((e: unknown) => e);
    expect(collabErr).toBeInstanceOf(TodoAuthError);
    expect(collaboratorsDenied.calls.some((c) => c.url.includes("/collaborators"))).toBe(true);
  });

  it("listComments skips the user lookup when no comment has an author id", async () => {
    const { fetchImpl, calls } = fakeFetch(() => ({
      json: page([
        { id: "c1", content: "anon", posted_at: "2026-12-14T10:00:00Z" },
        { id: "c2", content: "null", posted_at: "2026-12-14T11:00:00Z", posted_uid: null },
      ]),
    }));
    await expect(todoistProvider(KEY, fetchImpl).listComments("t1", "p1")).resolves.toEqual([
      { postedAt: "2026-12-14T10:00:00Z", content: "anon" },
      { postedAt: "2026-12-14T11:00:00Z", content: "null" },
    ]);
    expect(calls.some((c) => new URL(c.url).pathname.endsWith("/user"))).toBe(false);
    expect(calls.some((c) => c.url.includes("/collaborators"))).toBe(false);
  });

  it("due dates with a timezone compare by their local calendar day", async () => {
    const savedTz = process.env.TZ;
    process.env.TZ = "Europe/Warsaw";
    try {
      // 23:30 UTC on the 10th is 00:30 on the 11th in Warsaw.
      const now = () => new Date(2031, 2, 11, 12, 0, 0);
      const { fetchImpl } = fakeFetch((c) =>
        new URL(c.url).pathname.endsWith("/sections")
          ? { json: page([{ id: "s1", name: "pavilio" }]) }
          : {
              json: page([
                { id: "z", content: "Z", due: { date: "2031-03-10T23:30:00Z" }, section_id: "s1" },
                { id: "o", content: "O", due: { date: "2031-03-10T23:30:00-02:00" }, section_id: "s1" },
                { id: "f", content: "F", due: { date: "2031-03-10T23:30:00" }, section_id: "s1" },
                { id: "d", content: "D", due: { date: "2031-03-11" }, section_id: "s1" },
              ]),
            },
      );
      const tasks = await todoistProvider(KEY, fetchImpl, now).listTasks("p1", ["s1"]);
      const flags = Object.fromEntries(tasks.map((t) => [t.id, [t.due?.isOverdue, t.due?.isToday]]));
      expect(flags).toEqual({
        z: [false, true],
        o: [false, true],
        // A floating datetime and a plain date keep their written day.
        f: [true, false],
        d: [false, true],
      });
      expect(tasks[0].due?.date).toBe("2031-03-10T23:30:00Z");
      // Zoned datetimes show their local time; a plain date has none.
      const times = Object.fromEntries(tasks.map((t) => [t.id, t.due?.time]));
      expect(times).toEqual({ z: "00:30", o: "02:30", f: "23:30", d: undefined });
    } finally {
      if (savedTz === undefined) delete process.env.TZ;
      else process.env.TZ = savedTz;
    }
  });

  it("compareTodos orders zoned datetimes by their local day and time", () => {
    const savedTz = process.env.TZ;
    process.env.TZ = "Europe/Warsaw";
    try {
      const t = (id: string, date: string): RawTodoTask => ({
        id,
        title: id,
        description: "",
        recurring: false,
        priority: 4,
        commentCount: 0,
        section: "s",
        labels: [],
        url: "",
        due: { date, isOverdue: false, isToday: false },
      });
      // 23:30 UTC on the 10th is 00:30 on the 11th in Warsaw: after the 11th's all-day task.
      const list = [t("late", "2031-03-11T01:00:00"), t("zoned", "2031-03-10T23:30:00Z"), t("day", "2031-03-11"), t("prev", "2031-03-10T23:00:00")];
      expect([...list].sort(compareTodos).map((x) => x.id)).toEqual(["prev", "day", "zoned", "late"]);
    } finally {
      if (savedTz === undefined) delete process.env.TZ;
      else process.env.TZ = savedTz;
    }
  });

  it("compareTodos orders dues within the same minute by their seconds before priority", () => {
    const savedTz = process.env.TZ;
    process.env.TZ = "Europe/Warsaw";
    try {
      const t = (id: string, date: string, priority: 1 | 2 | 3 | 4): RawTodoTask => ({
        id,
        title: id,
        description: "",
        recurring: false,
        priority,
        commentCount: 0,
        section: "s",
        labels: [],
        url: "",
        due: { date, isOverdue: false, isToday: false },
      });
      const floating = [t("later", "2031-03-11T09:15:40", 1), t("earlier", "2031-03-11T09:15:05", 4)];
      expect([...floating].sort(compareTodos).map((x) => x.id)).toEqual(["earlier", "later"]);
      const zoned = [t("later", "2031-03-11T08:15:40Z", 1), t("earlier", "2031-03-11T08:15:05Z", 4)];
      expect([...zoned].sort(compareTodos).map((x) => x.id)).toEqual(["earlier", "later"]);
    } finally {
      if (savedTz === undefined) delete process.env.TZ;
      else process.env.TZ = savedTz;
    }
  });

  describe("setDue", () => {
    /** The sync commands of a form-encoded `/sync` call. */
    const commandsOf = (call: Call) =>
      JSON.parse(new URLSearchParams(call.body as string).get("commands") ?? "null") as {
        type: string;
        uuid: string;
        args: Record<string, unknown>;
      }[];

    /**
     * A fake Todoist answering `GET /tasks/:id` with `task` and every sync command with
     * `status` (recorded shape: `{ sync_status: { <uuid>: "ok" }, temp_id_mapping: {} }`).
     */
    function dueRoute(task: unknown, status: unknown = "ok") {
      return fakeFetch((c) => {
        if (c.method === "GET") return { json: task };
        const sync_status = Object.fromEntries(commandsOf(c).map((cmd) => [cmd.uuid, status]));
        return { json: { sync_status, temp_id_mapping: {}, full_sync: false, sync_token: "tok" } };
      });
    }

    it("setDue keeps the time of day", async () => {
      const savedTz = process.env.TZ;
      process.env.TZ = "Europe/Warsaw";
      try {
        const floating = dueRoute({
          id: "t1",
          content: "A",
          due: { date: "2026-12-15T14:00:00", string: "Dec 15 2pm", lang: "en", is_recurring: false, timezone: null },
        });
        await todoistProvider(KEY, floating.fetchImpl).setDue("t1", "2026-12-16", { dropRecurrence: false });
        expect(floating.calls.map((c) => [c.method, c.url])).toEqual([
          ["GET", `${BASE}/tasks/t1`],
          ["POST", `${BASE}/sync`],
        ]);
        expect(floating.calls[1].headers["content-type"]).toBe("application/x-www-form-urlencoded");
        expect(commandsOf(floating.calls[1])).toEqual([
          { type: "item_update", uuid: expect.any(String), args: { id: "t1", due: { date: "2026-12-16T14:00:00", lang: "en" } } },
        ]);

        // 13:00Z is 14:00 in Warsaw: the new instant is 14:00 local on the 16th, zone kept.
        const zoned = dueRoute({
          id: "t2",
          content: "B",
          due: { date: "2026-12-15T13:00:00Z", string: "Dec 15 2pm", lang: "en", is_recurring: false, timezone: "Europe/Warsaw" },
        });
        await todoistProvider(KEY, zoned.fetchImpl).setDue("t2", "2026-12-16", { dropRecurrence: false });
        expect(commandsOf(zoned.calls[1])[0].args).toEqual({
          id: "t2",
          due: { date: "2026-12-16T13:00:00Z", timezone: "Europe/Warsaw", lang: "en" },
        });

        const allDay = dueRoute({ id: "t3", content: "C", due: { date: "2026-12-15", string: "Dec 15", is_recurring: false } });
        await todoistProvider(KEY, allDay.fetchImpl).setDue("t3", "2026-12-16", { dropRecurrence: false });
        expect(commandsOf(allDay.calls[1])[0].args).toEqual({ id: "t3", due: { date: "2026-12-16" } });

        const undated = dueRoute({ id: "t4", content: "D", due: null });
        await todoistProvider(KEY, undated.fetchImpl).setDue("t4", "2026-12-16", { dropRecurrence: false });
        expect(commandsOf(undated.calls[1])[0].args).toEqual({ id: "t4", due: { date: "2026-12-16" } });
      } finally {
        if (savedTz === undefined) delete process.env.TZ;
        else process.env.TZ = savedTz;
      }
    });

    it("setDue moves a zoned due in the task's timezone", async () => {
      // The server's own zone must not leak in: run on UTC.
      const savedTz = process.env.TZ;
      process.env.TZ = "UTC";
      try {
        // 13:00Z is 14:00 in Warsaw (CET); across the DST switch 14:00 CEST is 12:00Z.
        const warsaw = dueRoute({
          id: "t1",
          content: "A",
          due: { date: "2026-03-27T13:00:00Z", string: "Mar 27 2pm", is_recurring: false, timezone: "Europe/Warsaw" },
        });
        await todoistProvider(KEY, warsaw.fetchImpl).setDue("t1", "2026-03-30", { dropRecurrence: false });
        expect(commandsOf(warsaw.calls[1])[0].args).toEqual({
          id: "t1",
          due: { date: "2026-03-30T12:00:00Z", timezone: "Europe/Warsaw" },
        });

        // Doist's moveFixedDateTime example: 02:00Z on Dec 11 is 9pm Dec 10 in New York;
        // moved to Dec 12 it is 9pm Dec 12 NY, i.e. 02:00Z on Dec 13.
        const newYork = dueRoute({
          id: "t2",
          content: "B",
          due: { date: "2026-12-11T02:00:00Z", string: "Dec 10 9pm", is_recurring: false, timezone: "America/New_York" },
        });
        await todoistProvider(KEY, newYork.fetchImpl).setDue("t2", "2026-12-12", { dropRecurrence: false });
        expect(commandsOf(newYork.calls[1])[0].args).toEqual({
          id: "t2",
          due: { date: "2026-12-13T02:00:00Z", timezone: "America/New_York" },
        });
      } finally {
        if (savedTz === undefined) delete process.env.TZ;
        else process.env.TZ = savedTz;
      }
    });

    it("setDue keeps the recurrence of a recurring todo", async () => {
      // Recorded `GET /api/v1/tasks/:id` due of a recurring todo.
      const { fetchImpl, calls } = dueRoute({
        id: "6X7rM8997g3RQmvh",
        content: "Water plants",
        due: { date: "2026-12-15T14:00:00", string: "every day at 14:00", lang: "en", is_recurring: true, timezone: null },
      });
      await todoistProvider(KEY, fetchImpl).setDue("6X7rM8997g3RQmvh", "2026-12-16", { dropRecurrence: false });
      // The exact Todoist call: a sync item_update moving this iteration's date while
      // re-sending the recurrence string (what Todoist's own reschedule does).
      expect(calls[1].method).toBe("POST");
      expect(calls[1].url).toBe(`${BASE}/sync`);
      expect(commandsOf(calls[1])).toEqual([
        {
          type: "item_update",
          uuid: expect.any(String),
          args: {
            id: "6X7rM8997g3RQmvh",
            due: { date: "2026-12-16T14:00:00", string: "every day at 14:00", is_recurring: true, lang: "en" },
          },
        },
      ]);

      // A command Todoist refuses in sync_status is an error, not a silent success.
      const refused = dueRoute(
        { id: "t1", content: "A", due: { date: "2026-12-15", string: "every day", is_recurring: true } },
        { error_code: 20, error: "Item not found" },
      );
      const err = await todoistProvider(KEY, refused.fetchImpl)
        .setDue("t1", "2026-12-16", { dropRecurrence: false })
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(Error);
      expect((err as Error).message).toContain("Item not found");
    });

    it("setDue null removes the date", async () => {
      const { fetchImpl, calls } = dueRoute({ id: "t1", content: "A" });
      await todoistProvider(KEY, fetchImpl).setDue("t1", null, { dropRecurrence: true });
      expect(calls).toHaveLength(1);
      expect(calls[0].url).toBe(`${BASE}/sync`);
      expect(commandsOf(calls[0])).toEqual([
        { type: "item_update", uuid: expect.any(String), args: { id: "t1", due: null } },
      ]);
    });
  });

  describe("setLabel", () => {
    /**
     * A fake Todoist with personal `labels` and one task `t1` carrying `taskLabels`; it records
     * calls and answers label creation and task updates like v1 (the created / updated object).
     */
    function labelRoute(labels: string[], taskLabels: string[]) {
      return fakeFetch((c) => {
        const url = new URL(c.url);
        if (url.pathname.endsWith("/labels")) {
          if (c.method === "GET") return { json: page(labels.map((name, i) => ({ id: `l${i}`, name }))) };
          return { json: { id: "lnew", ...(c.body as object) } };
        }
        if (c.method === "GET") return { json: { id: "t1", content: "A", labels: taskLabels } };
        return { json: { id: "t1", content: "A", ...(c.body as object) } };
      });
    }
    const updatesOf = (calls: Call[]) =>
      calls.filter((c) => c.method === "POST" && new URL(c.url).pathname.endsWith("/tasks/t1"));

    it("setLabel creates the in-progress label when missing, once", async () => {
      const { fetchImpl, calls } = labelRoute(["MIT"], []);
      const provider = todoistProvider(KEY, fetchImpl);
      await provider.setLabel("t1", IN_PROGRESS_LABEL, true);
      await provider.setLabel("t1", IN_PROGRESS_LABEL, true);
      const labelCalls = calls.filter((c) => new URL(c.url).pathname.endsWith("/labels"));
      expect(labelCalls.map((c) => [c.method, c.body])).toEqual([
        ["GET", undefined],
        ["POST", { name: "in-progress" }],
      ]);
      expect(updatesOf(calls).map((c) => c.body)).toEqual([{ labels: ["in-progress"] }, { labels: ["in-progress"] }]);

      // An existing personal label is not created again.
      const existing = labelRoute(["in-progress"], []);
      await todoistProvider(KEY, existing.fetchImpl).setLabel("t1", IN_PROGRESS_LABEL, true);
      expect(existing.calls.some((c) => c.method === "POST" && c.url.endsWith("/labels"))).toBe(false);
      expect(updatesOf(existing.calls)).toHaveLength(1);
    });

    it("setLabel adds without dropping other labels", async () => {
      const { fetchImpl, calls } = labelRoute(["MIT", "in-progress"], ["MIT", "WnP"]);
      await todoistProvider(KEY, fetchImpl).setLabel("t1", IN_PROGRESS_LABEL, true);
      expect(calls[0].method).toBe("GET");
      expect(calls[0].url).toBe(`${BASE}/tasks/t1`);
      const updates = updatesOf(calls);
      expect(updates).toHaveLength(1);
      expect(updates[0].url).toBe(`${BASE}/tasks/t1`);
      expect(updates[0].body).toEqual({ labels: ["MIT", "WnP", "in-progress"] });

      // Already on: no task update is sent.
      const already = labelRoute(["in-progress"], ["MIT", "in-progress"]);
      await todoistProvider(KEY, already.fetchImpl).setLabel("t1", IN_PROGRESS_LABEL, true);
      expect(updatesOf(already.calls)).toHaveLength(0);
    });

    it("setLabel off removes only in-progress", async () => {
      const { fetchImpl, calls } = labelRoute(["in-progress"], ["MIT", "in-progress", "WnP"]);
      await todoistProvider(KEY, fetchImpl).setLabel("t1", IN_PROGRESS_LABEL, false);
      expect(updatesOf(calls).map((c) => c.body)).toEqual([{ labels: ["MIT", "WnP"] }]);
      // Turning a label off never needs the personal labels.
      expect(calls.some((c) => c.url.includes("/labels"))).toBe(false);

      // Already off: no task update is sent.
      const already = labelRoute([], ["MIT"]);
      await todoistProvider(KEY, already.fetchImpl).setLabel("t1", IN_PROGRESS_LABEL, false);
      expect(updatesOf(already.calls)).toHaveLength(0);
    });

    it("setLabel writes for one task run in arrival order across providers", async () => {
      // A stateful Todoist: task updates change the stored labels; listing personal labels waits
      // on `release`, so an `on` request pauses in label creation while an `off` arrives.
      let taskLabels: string[] = [];
      let release!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
        const url = new URL(String(input));
        const method = init?.method ?? "GET";
        let json: unknown;
        if (url.pathname.endsWith("/labels")) {
          if (method === "GET") await gate;
          json = method === "GET" ? page([]) : { id: "lnew", name: IN_PROGRESS_LABEL };
        } else {
          if (method === "POST") taskLabels = (parseBody(init) as { labels: string[] }).labels;
          json = { id: "t1", content: "A", labels: taskLabels };
        }
        return new Response(JSON.stringify(json), { headers: { "content-type": "application/json" } });
      }) as typeof fetch;
      const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

      const on = todoistProvider(KEY, fetchImpl).setLabel("t1", IN_PROGRESS_LABEL, true);
      await tick();
      const off = todoistProvider(KEY, fetchImpl).setLabel("t1", IN_PROGRESS_LABEL, false);
      await tick();
      release();
      await Promise.all([on, off]);

      // The later `off` wins: the todo is not left in progress.
      expect(taskLabels).toEqual([]);
    });
  });
  describe("renameTask", () => {
    it("renameTask sends the new content to the task", async () => {
      const { fetchImpl, calls } = fakeFetch((c) => ({ json: { id: "t1", ...(c.body as object) } }));
      await todoistProvider(KEY, fetchImpl).renameTask("t1", "[pavilio] Shared D");
      expect(calls.map((c) => [c.method, c.url, c.body])).toEqual([
        ["POST", `${BASE}/tasks/t1`, { content: "[pavilio] Shared D" }],
      ]);
    });

    it("renameTask raises TodoAuthError on 401", async () => {
      const { fetchImpl } = fakeFetch(() => ({ status: 401 }));
      await expect(todoistProvider(KEY, fetchImpl).renameTask("t1", "x")).rejects.toBeInstanceOf(TodoAuthError);
    });
  });
});
