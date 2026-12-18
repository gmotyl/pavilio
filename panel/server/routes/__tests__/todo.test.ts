import { mkdirSync, writeFileSync } from "fs";
import { join } from "path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import request from "supertest";
import { makeApp, withProjectsDir } from "../../test-kit";
import { TodoAuthError, todoistProvider, type TodoProvider, type RawTodoTask, type TodoTask } from "../../lib/todo/provider";
import { createTodoRouter, type TodoProviderFactory } from "../todo";

const KEY = "sekret-todoist-key-123";
const ws = withProjectsDir("todo-");

function seedProject(name: string, group?: string) {
  mkdirSync(join(ws.dir(), name), { recursive: true });
  const fm = group ? `---\ngroup: ${group}\n---\n` : "";
  writeFileSync(join(ws.dir(), name, "PROJECT.md"), `${fm}# ${name}\n`);
}

// `[ai-server-agent] C` in the default fake belongs to a live project, so it stays foreign.
beforeEach(() => seedProject("ai-server-agent", "workspace"));

function writeKey(key = KEY) {
  writeFileSync(
    join(ws.root(), ".mcp.json"),
    JSON.stringify({ mcpServers: { todoist: { env: { TODOIST_API_KEY: key } } } }),
  );
}

function task(id: string, title: string, section: string): RawTodoTask {
  return {
    id,
    title,
    description: "",
    recurring: false,
    priority: 4,
    commentCount: 0,
    section,
    labels: [],
    url: `https://app.todoist.com/app/task/${id}`,
  };
}

/** A fake Todoist: sections by name, tasks keyed by section id. */
function fakeProvider(opts: {
  sections?: { id: string; name: string }[];
  tasks?: Record<string, RawTodoTask[]>;
  ensureSectionError?: Error;
} = {}) {
  const sections = opts.sections ?? [
    { id: "s-ws", name: "workspace" },
    { id: "s-pv", name: "pavilio" },
  ];
  const tasks = opts.tasks ?? {
    "s-ws": [task("1", "[pavilio] A", "workspace"), task("3", "[ai-server-agent] C", "workspace")],
    "s-pv": [task("2", "Pavilio: B", "pavilio")],
  };
  const provider = {
    findProject: vi.fn<TodoProvider["findProject"]>(async () => "p1"),
    ensureProject: vi.fn<TodoProvider["ensureProject"]>(async () => "p1"),
    ensureSection: vi.fn<TodoProvider["ensureSection"]>(async (_p, name) => {
      if (opts.ensureSectionError) throw opts.ensureSectionError;
      const found = sections.find((s) => s.name === name);
      if (found) return found.id;
      const created = { id: `s-${name}`, name };
      sections.push(created);
      return created.id;
    }),
    listSections: vi.fn<TodoProvider["listSections"]>(async () => [...sections]),
    listTasks: vi.fn<TodoProvider["listTasks"]>(async (_p, ids) => ids.flatMap((id) => tasks[id] ?? [])),
    closeTask: vi.fn<TodoProvider["closeTask"]>(async () => {}),
    setDue: vi.fn<TodoProvider["setDue"]>(async () => {}),
    setLabel: vi.fn<TodoProvider["setLabel"]>(async () => {}),
    renameTask: vi.fn<TodoProvider["renameTask"]>(async () => {}),
    listComments: vi.fn<TodoProvider["listComments"]>(async () => [
      { author: "greg", postedAt: "2026-12-15T10:00:00Z", content: "note" },
    ]),
  };
  return provider;
}

function appWith(provider: TodoProvider, now?: () => Date) {
  const factory = vi.fn<TodoProviderFactory>(() => provider);
  const app = makeApp(
    createTodoRouter({ workspaceRoot: ws.root(), projectsDir: ws.dir(), providerFactory: factory, now }),
    "/api/todo",
  );
  return { app, factory };
}

describe("todo routes", () => {
  it("returns unconfigured without a key", async () => {
    seedProject("pavilio", "workspace");
    const { app, factory } = appWith(fakeProvider());
    const res = await request(app).get("/api/todo/pavilio");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: "unconfigured" });
    expect(factory).not.toHaveBeenCalled();

    expect((await request(app).get("/api/todo/nope")).status).toBe(404);
  });

  it("returns rejected on an auth error", async () => {
    seedProject("pavilio", "workspace");
    writeKey();
    const provider = fakeProvider();
    provider.ensureProject.mockRejectedValue(new TodoAuthError("Todoist rejected the key"));
    const { app, factory } = appWith(provider);
    const res = await request(app).get("/api/todo/pavilio");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: "rejected" });
    expect(factory).toHaveBeenCalledWith(KEY);
  });

  it("returns rejected (not a warning) when ensureSection hits an auth error", async () => {
    seedProject("pavilio", "workspace");
    writeKey();
    // The write section is missing, so the GET has to create it.
    const provider = fakeProvider({
      sections: [{ id: "s-pv", name: "pavilio" }],
      ensureSectionError: new TodoAuthError("Todoist rejected the key"),
    });
    const res = await request(appWith(provider).app).get("/api/todo/pavilio");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: "rejected" });
  });

  it("answers 401 unconfigured to close and comments without a key", async () => {
    seedProject("pavilio", "workspace");
    const { app, factory } = appWith(fakeProvider());
    const closed = await request(app).post("/api/todo/pavilio/tasks/1/close");
    expect(closed.status).toBe(401);
    expect(closed.body).toEqual({ status: "unconfigured" });
    const comments = await request(app).get("/api/todo/pavilio/tasks/1/comments");
    expect(comments.status).toBe(401);
    expect(comments.body).toEqual({ status: "unconfigured" });
    expect(factory).not.toHaveBeenCalled();
  });

  it("lists prefix-matching tasks from group and project sections", async () => {
    seedProject("pavilio", "workspace");
    writeKey();
    const { app } = appWith(fakeProvider());
    const res = await request(app).get("/api/todo/pavilio");
    expect(res.status).toBe(200);
    expect(res.body.status).toBe("ok");
    expect(res.body.writeSection).toBe("workspace");
    expect(res.body.sections).toEqual(["workspace", "pavilio"]);
    // The write section's link: the Todoist project, since a section URL format is unverified.
    expect(res.body.sectionUrl).toBe("https://app.todoist.com/app/project/p1");
    expect(res.body.tasks.map((t: TodoTask) => [t.id, t.title, t.section])).toEqual([
      ["1", "A", "workspace"],
      ["2", "B", "pavilio"],
    ]);
    expect(res.body.warning).toBeUndefined();
  });

  it("passes due time and labels through unchanged", async () => {
    seedProject("pavilio", "workspace");
    writeKey();
    const timed: RawTodoTask = {
      ...task("1", "[pavilio] A", "workspace"),
      due: { date: "2031-03-10T09:00:00", time: "09:00", isOverdue: false, isToday: true },
      labels: [{ name: "important", color: "#db4035" }, { name: "next" }],
    };
    const { app } = appWith(fakeProvider({ tasks: { "s-ws": [timed] } }));
    const res = await request(app).get("/api/todo/pavilio");
    expect(res.status).toBe(200);
    expect(res.body.tasks).toEqual([{ ...timed, title: "A", scope: "project" }]);
  });

  it("sorts by due day and time (all-day first within a day), then priority, no date last", async () => {
    seedProject("pavilio", "workspace");
    writeKey();
    const t = (id: string, section: string, priority: TodoTask["priority"], date?: string): RawTodoTask => ({
      ...task(id, `[pavilio] ${id}`, section),
      priority,
      ...(date ? { due: { date, isOverdue: false, isToday: false } } : {}),
    });
    const tasks = {
      "s-ws": [
        t("A", "workspace", 1),
        t("B", "workspace", 4, "2031-03-12"),
        t("C", "workspace", 4, "2031-03-10T09:00:00"),
        t("D", "workspace", 2, "2031-03-10"),
        t("E", "workspace", 1, "2031-03-12"),
      ],
      "s-pv": [
        t("F", "pavilio", 4, "2031-03-09"),
        t("G", "pavilio", 4, "2031-03-10T08:00:00"),
        t("H", "pavilio", 4),
        t("I", "pavilio", 1, "2031-03-12"),
      ],
    };
    const { app } = appWith(fakeProvider({ tasks }));
    const res = await request(app).get("/api/todo/pavilio");
    expect(res.status).toBe(200);
    // Oldest day first (so overdue, then today, then later); equal keys keep Todoist order (E before I).
    expect(res.body.tasks.map((x: TodoTask) => x.id)).toEqual(["F", "D", "G", "C", "E", "I", "B", "A", "H"]);
  });

  it("one GET lists the sections once when the write section exists", async () => {
    seedProject("pavilio", "workspace");
    writeKey();
    const calls: string[] = [];
    const page = (results: unknown[]) => new Response(JSON.stringify({ results, next_cursor: null }), { status: 200 });
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input));
      calls.push(`${init?.method ?? "GET"} ${url.pathname.replace("/api/v1", "")}`);
      if (url.pathname.endsWith("/projects")) return page([{ id: "p1", name: "Pavilio" }]);
      if (url.pathname.endsWith("/sections")) {
        return page([
          { id: "s-ws", name: "workspace" },
          { id: "s-pv", name: "pavilio" },
        ]);
      }
      if (url.pathname.endsWith("/tasks")) return page([]);
      return new Response(null, { status: 404 });
    }) as typeof fetch;
    const app = makeApp(
      createTodoRouter({
        workspaceRoot: ws.root(),
        projectsDir: ws.dir(),
        providerFactory: (key) => todoistProvider(key, fetchImpl),
      }),
      "/api/todo",
    );
    const res = await request(app).get("/api/todo/pavilio");
    expect(res.body.status).toBe("ok");
    expect(calls.filter((c) => c === "GET /sections")).toHaveLength(1);
    // Nothing is created; the sync notes read is a POST by API design.
    expect(calls.filter((c) => c.startsWith("POST") && c !== "POST /sync")).toEqual([]);
  });

  it("ensures the write section and warns when that fails", async () => {
    seedProject("pavilio", "workspace");
    writeKey();
    // Neither section exists: only the write section gets created, the read-only one is skipped.
    const ok = fakeProvider({ sections: [], tasks: {} });
    const res = await request(appWith(ok).app).get("/api/todo/pavilio");
    expect(res.body.status).toBe("ok");
    expect(ok.ensureSection).toHaveBeenCalledTimes(1);
    expect(ok.ensureSection).toHaveBeenCalledWith("p1", "workspace");
    expect(ok.listTasks).toHaveBeenCalledWith("p1", ["s-workspace"]);

    // Creating the write section fails: the list still loads what can be read, with a warning.
    const failing = fakeProvider({
      sections: [{ id: "s-pv", name: "pavilio" }],
      tasks: { "s-pv": [task("2", "[pavilio] B", "pavilio")] },
      ensureSectionError: new Error("Todoist 500"),
    });
    const res2 = await request(appWith(failing).app).get("/api/todo/pavilio");
    expect(res2.status).toBe(200);
    expect(res2.body.status).toBe("ok");
    expect(res2.body.warning).toMatch(/workspace/);
    expect(res2.body.tasks.map((t: TodoTask) => t.title)).toEqual(["B"]);
  });

  it("refuses to close or read comments of a foreign task", async () => {
    seedProject("pavilio", "workspace");
    writeKey();
    const provider = fakeProvider();
    const { app } = appWith(provider);

    // Task 3 sits in a read section but carries another project's prefix.
    expect((await request(app).post("/api/todo/pavilio/tasks/3/close")).status).toBe(404);
    expect((await request(app).post("/api/todo/pavilio/tasks/999/close")).status).toBe(404);
    expect((await request(app).get("/api/todo/pavilio/tasks/3/comments")).status).toBe(404);
    expect(provider.closeTask).not.toHaveBeenCalled();
    expect(provider.listComments).not.toHaveBeenCalled();

    expect((await request(app).post("/api/todo/nope/tasks/1/close")).status).toBe(404);

    const closed = await request(app).post("/api/todo/pavilio/tasks/1/close");
    expect(closed.status).toBe(204);
    expect(provider.closeTask).toHaveBeenCalledWith("1");
    const comments = await request(app).get("/api/todo/pavilio/tasks/2/comments");
    expect(comments.status).toBe(200);
    expect(comments.body).toEqual([{ author: "greg", postedAt: "2026-12-15T10:00:00Z", content: "note" }]);
    // The Todoist project id is passed so author names can be resolved.
    expect(provider.listComments).toHaveBeenCalledWith("2", "p1");
  });

  it("close and comments only look the project up, never create it", async () => {
    seedProject("pavilio", "workspace");
    writeKey();
    const provider = fakeProvider();
    const { app } = appWith(provider);
    expect((await request(app).post("/api/todo/pavilio/tasks/1/close")).status).toBe(204);
    expect((await request(app).get("/api/todo/pavilio/tasks/2/comments")).status).toBe(200);
    expect(provider.findProject).toHaveBeenCalledWith("Pavilio");
    expect(provider.ensureProject).not.toHaveBeenCalled();
    expect(provider.ensureSection).not.toHaveBeenCalled();

    // No Todoist project yet: 404, and nothing is created.
    const empty = fakeProvider();
    empty.findProject.mockResolvedValue(null);
    const emptyApp = appWith(empty).app;
    expect((await request(emptyApp).post("/api/todo/pavilio/tasks/1/close")).status).toBe(404);
    expect((await request(emptyApp).get("/api/todo/pavilio/tasks/1/comments")).status).toBe(404);
    expect(empty.ensureProject).not.toHaveBeenCalled();
    expect(empty.ensureSection).not.toHaveBeenCalled();
    expect(empty.listSections).not.toHaveBeenCalled();
    expect(empty.closeTask).not.toHaveBeenCalled();
    expect(empty.listComments).not.toHaveBeenCalled();
  });

  it("never serialises the key", async () => {
    seedProject("pavilio", "workspace");
    writeKey();
    const bodies: string[] = [];
    const ok = appWith(fakeProvider()).app;
    bodies.push((await request(ok).get("/api/todo/pavilio")).text);
    bodies.push((await request(ok).get("/api/todo/pavilio/tasks/1/comments")).text);

    const leaky = fakeProvider();
    leaky.listSections.mockRejectedValue(new Error(`boom with ${KEY}`));
    const errApp = appWith(leaky).app;
    const failed = await request(errApp).get("/api/todo/pavilio");
    expect(failed.status).toBe(502);
    bodies.push(failed.text);
    bodies.push((await request(errApp).post("/api/todo/pavilio/tasks/1/close")).text);

    const rejecting = fakeProvider();
    rejecting.closeTask.mockRejectedValue(new TodoAuthError("rejected"));
    const rejected = await request(appWith(rejecting).app).post("/api/todo/pavilio/tasks/1/close");
    expect(rejected.status).toBe(401);
    expect(rejected.body).toEqual({ status: "rejected" });
    bodies.push(rejected.text);

    for (const body of bodies) expect(body).not.toContain(KEY);
  });

  describe("due route", () => {
    /** Task 1 is a plain todo, task 2 a recurring one; both in pavilio's read set. */
    function dueProvider() {
      return fakeProvider({
        tasks: {
          "s-ws": [task("1", "[pavilio] A", "workspace"), task("3", "[ai-server-agent] C", "workspace")],
          "s-pv": [{ ...task("2", "[pavilio] B", "pavilio"), recurring: true }],
        },
      });
    }

    it("due route maps today and tomorrow to local dates", async () => {
      seedProject("pavilio", "workspace");
      writeKey();
      const provider = dueProvider();
      // 23:30 local on the last day of the year: tomorrow rolls the month and the year.
      const { app } = appWith(provider, () => new Date(2026, 11, 31, 23, 30));
      const today = await request(app).post("/api/todo/pavilio/tasks/1/due").send({ day: "today" });
      expect(today.status).toBe(204);
      expect(provider.setDue).toHaveBeenLastCalledWith("1", "2026-12-31", { dropRecurrence: false });
      const tomorrow = await request(app).post("/api/todo/pavilio/tasks/2/due").send({ day: "tomorrow" });
      expect(tomorrow.status).toBe(204);
      expect(provider.setDue).toHaveBeenLastCalledWith("2", "2027-01-01", { dropRecurrence: false });
      const none = await request(app).post("/api/todo/pavilio/tasks/1/due").send({ day: "none" });
      expect(none.status).toBe(204);
      expect(provider.setDue).toHaveBeenLastCalledWith("1", null, { dropRecurrence: false });

      const rejecting = dueProvider();
      rejecting.setDue.mockRejectedValue(new TodoAuthError("rejected"));
      const rejected = await request(appWith(rejecting).app)
        .post("/api/todo/pavilio/tasks/1/due")
        .send({ day: "today" });
      expect(rejected.status).toBe(401);
      expect(rejected.body).toEqual({ status: "rejected" });
    });

    it("due route answers 409 for none on a recurring todo without dropRecurrence", async () => {
      seedProject("pavilio", "workspace");
      writeKey();
      const provider = dueProvider();
      const { app } = appWith(provider);
      const refused = await request(app).post("/api/todo/pavilio/tasks/2/due").send({ day: "none" });
      expect(refused.status).toBe(409);
      expect(provider.setDue).not.toHaveBeenCalled();

      const dropped = await request(app)
        .post("/api/todo/pavilio/tasks/2/due")
        .send({ day: "none", dropRecurrence: true });
      expect(dropped.status).toBe(204);
      expect(provider.setDue).toHaveBeenCalledWith("2", null, { dropRecurrence: true });
    });

    it("due route answers 404 outside the read set", async () => {
      seedProject("pavilio", "workspace");
      writeKey();
      const provider = dueProvider();
      const { app } = appWith(provider);
      expect((await request(app).post("/api/todo/pavilio/tasks/3/due").send({ day: "today" })).status).toBe(404);
      expect((await request(app).post("/api/todo/pavilio/tasks/999/due").send({ day: "today" })).status).toBe(404);
      expect((await request(app).post("/api/todo/nope/tasks/1/due").send({ day: "today" })).status).toBe(404);
      expect(provider.setDue).not.toHaveBeenCalled();
    });

    it("due route answers 400 for a malformed body", async () => {
      seedProject("pavilio", "workspace");
      writeKey();
      const provider = dueProvider();
      const { app, factory } = appWith(provider);
      const badDay = await request(app).post("/api/todo/pavilio/tasks/1/due").send({ day: "yesterday" });
      expect(badDay.status).toBe(400);
      expect(badDay.body.error).toMatch(/day must be/);
      const badFlag = await request(app)
        .post("/api/todo/pavilio/tasks/2/due")
        .send({ day: "none", dropRecurrence: "yes" });
      expect(badFlag.status).toBe(400);
      expect((await request(app).post("/api/todo/pavilio/tasks/1/due")).status).toBe(400);
      expect(factory).not.toHaveBeenCalled();
      expect(provider.setDue).not.toHaveBeenCalled();
    });
  });

  describe("progress route", () => {
    function progressProvider() {
      return fakeProvider({
        tasks: { "s-ws": [task("1", "[pavilio] A", "workspace"), task("3", "[ai-server-agent] C", "workspace")] },
      });
    }

    it("progress route sets and clears the in-progress label", async () => {
      seedProject("pavilio", "workspace");
      writeKey();
      const provider = progressProvider();
      const { app } = appWith(provider);
      const on = await request(app).post("/api/todo/pavilio/tasks/1/progress").send({ on: true });
      expect(on.status).toBe(204);
      expect(provider.setLabel).toHaveBeenLastCalledWith("1", "in-progress", true);
      const off = await request(app).post("/api/todo/pavilio/tasks/1/progress").send({ on: false });
      expect(off.status).toBe(204);
      expect(provider.setLabel).toHaveBeenLastCalledWith("1", "in-progress", false);

      const rejecting = progressProvider();
      rejecting.setLabel.mockRejectedValue(new TodoAuthError("rejected"));
      const rejected = await request(appWith(rejecting).app)
        .post("/api/todo/pavilio/tasks/1/progress")
        .send({ on: true });
      expect(rejected.status).toBe(401);
      expect(rejected.body).toEqual({ status: "rejected" });
    });

    it("progress route answers 404 outside the read set", async () => {
      seedProject("pavilio", "workspace");
      writeKey();
      const provider = progressProvider();
      const { app } = appWith(provider);
      expect((await request(app).post("/api/todo/pavilio/tasks/3/progress").send({ on: true })).status).toBe(404);
      expect((await request(app).post("/api/todo/pavilio/tasks/999/progress").send({ on: true })).status).toBe(404);
      expect((await request(app).post("/api/todo/nope/tasks/1/progress").send({ on: true })).status).toBe(404);
      expect(provider.setLabel).not.toHaveBeenCalled();
    });

    it("progress route answers 400 for a malformed body", async () => {
      seedProject("pavilio", "workspace");
      writeKey();
      const provider = progressProvider();
      const { app, factory } = appWith(provider);
      const bad = await request(app).post("/api/todo/pavilio/tasks/1/progress").send({ on: "yes" });
      expect(bad.status).toBe(400);
      expect(bad.body.error).toMatch(/on must be a boolean/);
      expect((await request(app).post("/api/todo/pavilio/tasks/1/progress")).status).toBe(400);
      expect(factory).not.toHaveBeenCalled();
      expect(provider.setLabel).not.toHaveBeenCalled();
    });
  });
  describe("group todos", () => {
    /** The plan's scenario: A, B, E are pavilio's, C is ai-server-agent's, D is the group's. */
    function scenario() {
      return fakeProvider({
        tasks: {
          "s-ws": [
            task("A", "[pavilio] A", "workspace"),
            task("C", "[ai-server-agent] C", "workspace"),
            task("D", "Shared D", "workspace"),
            task("X", "[pavilio-x] X", "workspace"),
          ],
          "s-pv": [task("B", "[pavilio] B", "pavilio"), task("E", "Loose E", "pavilio")],
          "s-at": [task("F", "Loose F", "anytts")],
        },
        sections: [
          { id: "s-ws", name: "workspace" },
          { id: "s-pv", name: "pavilio" },
          { id: "s-at", name: "anytts" },
          { id: "s-gi", name: "gitara" },
        ],
      });
    }
    const rows = (body: { tasks: TodoTask[] }) => body.tasks.map((t) => [t.id, t.title, t.scope]);

    it("lists project todos, group todos, and hides another live project's", async () => {
      seedProject("pavilio", "workspace");
      writeKey();
      const res = await request(appWith(scenario()).app).get("/api/todo/pavilio");
      expect(res.status).toBe(200);
      expect(rows(res.body)).toEqual([
        ["A", "A", "project"],
        ["D", "Shared D", "group"],
        // `pavilio-x` is not a live project: its prefix does not hide the task.
        ["X", "[pavilio-x] X", "group"],
        ["B", "B", "project"],
        ["E", "Loose E", "project"],
      ]);
    });

    it("a sibling of the group lists the group todo too", async () => {
      seedProject("pavilio", "workspace");
      seedProject("anytts", "workspace");
      writeKey();
      const res = await request(appWith(scenario()).app).get("/api/todo/anytts");
      expect(rows(res.body)).toEqual([
        ["D", "Shared D", "group"],
        ["X", "[pavilio-x] X", "group"],
        ["F", "Loose F", "project"],
      ]);
    });

    it("an ungrouped project has no group todos and lists its section's unprefixed tasks", async () => {
      seedProject("gitara");
      writeKey();
      const provider = scenario();
      const res = await request(appWith(provider).app).get("/api/todo/gitara");
      expect(res.body.sections).toEqual(["gitara"]);
      expect(provider.listTasks).toHaveBeenCalledWith("p1", ["s-gi"]);

      const own = fakeProvider({
        sections: [{ id: "s-gi", name: "gitara" }],
        tasks: { "s-gi": [task("G", "Practice", "gitara"), task("H", "[gitara] Tune", "gitara")] },
      });
      const res2 = await request(appWith(own).app).get("/api/todo/gitara");
      expect(rows(res2.body)).toEqual([
        ["G", "Practice", "project"],
        ["H", "Tune", "project"],
      ]);
    });

    it("close works on a group todo", async () => {
      seedProject("pavilio", "workspace");
      writeKey();
      const provider = scenario();
      expect((await request(appWith(provider).app).post("/api/todo/pavilio/tasks/D/close")).status).toBe(204);
      expect(provider.closeTask).toHaveBeenCalledWith("D");
    });

    it("claim renames a group todo to the project's prefix", async () => {
      seedProject("pavilio", "workspace");
      writeKey();
      const provider = scenario();
      const res = await request(appWith(provider).app).post("/api/todo/pavilio/tasks/D/claim");
      expect(res.status).toBe(204);
      expect(provider.renameTask).toHaveBeenCalledTimes(1);
      expect(provider.renameTask).toHaveBeenCalledWith("D", "[pavilio] Shared D");
    });

    it("claim trims the group todo's title before prefixing it", async () => {
      seedProject("pavilio", "workspace");
      writeKey();
      const provider = fakeProvider({
        sections: [{ id: "s-ws", name: "workspace" }],
        tasks: { "s-ws": [task("D", "  Shared D", "workspace")] },
      });
      const res = await request(appWith(provider).app).post("/api/todo/pavilio/tasks/D/claim");
      expect(res.status).toBe(204);
      expect(provider.renameTask).toHaveBeenCalledWith("D", "[pavilio] Shared D");
    });

    it("claim answers 409 for a project todo and renames nothing", async () => {
      seedProject("pavilio", "workspace");
      writeKey();
      const provider = scenario();
      const { app } = appWith(provider);
      for (const id of ["A", "E"]) {
        const res = await request(app).post(`/api/todo/pavilio/tasks/${id}/claim`);
        expect(res.status).toBe(409);
        expect(res.body.error).toEqual(expect.any(String));
      }
      expect(provider.renameTask).not.toHaveBeenCalled();
    });

    it("claim answers 404 outside the read set, 401 without a key, 502 on failure", async () => {
      seedProject("pavilio", "workspace");
      const provider = scenario();
      const { app } = appWith(provider);
      expect((await request(app).post("/api/todo/pavilio/tasks/D/claim")).status).toBe(401);
      writeKey();
      expect((await request(app).post("/api/todo/pavilio/tasks/C/claim")).status).toBe(404);
      expect((await request(app).post("/api/todo/pavilio/tasks/F/claim")).status).toBe(404);
      expect((await request(app).post("/api/todo/nope/tasks/D/claim")).status).toBe(404);
      expect(provider.renameTask).not.toHaveBeenCalled();

      provider.renameTask.mockRejectedValue(new Error(`boom ${KEY}`));
      const failed = await request(app).post("/api/todo/pavilio/tasks/D/claim");
      expect(failed.status).toBe(502);
      expect(failed.text).not.toContain(KEY);
    });

    describe("concurrent claims", () => {
      /**
       * A fake whose rename really changes the stored title, and holds it until both
       * requests have read the set (or a fallback delay, when a lock keeps the second
       * request from reading before the first rename ends) — so the claims overlap.
       */
      function racy() {
        const shared = task("D", "Shared D", "workspace");
        const provider = fakeProvider({
          sections: [{ id: "s-ws", name: "workspace" }],
          tasks: { "s-ws": [shared] },
        });
        provider.renameTask.mockImplementation(async (_id, title) => {
          const started = Date.now();
          while (provider.listTasks.mock.calls.length < 2 && Date.now() - started < 50) {
            await new Promise((r) => setTimeout(r, 2));
          }
          shared.title = title;
        });
        return provider;
      }

      it("from two projects of the group: one 204, the other 404, one rename", async () => {
        seedProject("pavilio", "workspace");
        seedProject("anytts", "workspace");
        writeKey();
        const provider = racy();
        const { app } = appWith(provider);
        const statuses = (
          await Promise.all([
            request(app).post("/api/todo/pavilio/tasks/D/claim"),
            request(app).post("/api/todo/anytts/tasks/D/claim"),
          ])
        ).map((r) => r.status);
        expect(statuses.sort()).toEqual([204, 404]);
        expect(provider.renameTask).toHaveBeenCalledTimes(1);
      });

      it("from one project twice: 204 then 409, one rename", async () => {
        seedProject("pavilio", "workspace");
        writeKey();
        const provider = racy();
        const { app } = appWith(provider);
        const statuses = (
          await Promise.all([
            request(app).post("/api/todo/pavilio/tasks/D/claim"),
            request(app).post("/api/todo/pavilio/tasks/D/claim"),
          ])
        ).map((r) => r.status);
        expect(statuses.sort()).toEqual([204, 409]);
        expect(provider.renameTask).toHaveBeenCalledTimes(1);
        expect(provider.renameTask).toHaveBeenCalledWith("D", "[pavilio] Shared D");
      });

      it("a failed rename releases the task for the next claim", async () => {
        seedProject("pavilio", "workspace");
        writeKey();
        const provider = racy();
        const { app } = appWith(provider);
        provider.renameTask.mockRejectedValueOnce(new Error("boom"));
        expect((await request(app).post("/api/todo/pavilio/tasks/D/claim")).status).toBe(502);
        expect((await request(app).post("/api/todo/pavilio/tasks/D/claim")).status).toBe(204);
        expect(provider.renameTask).toHaveBeenCalledTimes(2);
      });
    });
  });
});
