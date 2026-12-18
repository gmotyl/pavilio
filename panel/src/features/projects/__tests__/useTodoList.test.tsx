import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TodoListResponse, TodoTask } from "../../../../shared/api/todo";
import { queryWrapper } from "../../../test-support/queryWrapper";
import { localISODate } from "../../time/dateLocal";
import { bucketOf } from "../dueColumns";
import { useClaimTodo, useCloseTodo, useMoveTodo, useTodoList, useTodoProgress } from "../useTodoList";

const PROJECT = "pavilio";

function task(over: Partial<TodoTask> & { id: string }): TodoTask {
  return {
    title: `Task ${over.id}`,
    description: "",
    recurring: false,
    priority: 4,
    commentCount: 0,
    section: "workspace",
    labels: [],
    url: `https://app.todoist.com/app/task/${over.id}`,
    scope: "project",
    ...over,
  };
}

const TODAY = localISODate();
const A = task({ id: "a", due: { date: "2020-01-01", isOverdue: true, isToday: false } });
const B = task({ id: "b", due: { date: "2020-01-02T09:30:00", time: "09:30", isOverdue: true, isToday: false } });
const C = task({ id: "c", labels: [{ name: "urgent", color: "#f00" }] });

const LIST: TodoListResponse = {
  status: "ok",
  writeSection: "workspace",
  sectionUrl: "https://app.todoist.com/app/project/p1",
  sections: ["workspace"],
  tasks: [A, B, C],
};

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

type Handler = (init?: RequestInit) => Response | Promise<Response>;
let routes: Record<string, Handler>;
let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  routes = { [`GET /api/todo/${PROJECT}`]: () => json(LIST) };
  fetchMock = vi.fn(async (input: string, init?: RequestInit) => {
    const key = `${init?.method ?? "GET"} ${String(input)}`;
    const handler = routes[key];
    return handler ? handler(init) : json({ error: `unexpected ${key}` }, 404);
  });
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/** A server answer the test settles by hand. */
function pending(key: string) {
  let settle!: (r: Response) => void;
  routes[key] = () => new Promise<Response>((r) => (settle = r));
  return (r: Response) => settle(r);
}

/** The list and the three mutations on one cache, as the Todo tab uses them. */
function setup() {
  const { client, wrapper } = queryWrapper();
  // Keep the settle-time refetch from repopulating the key, so the cache shows the rollback.
  vi.spyOn(client, "invalidateQueries").mockResolvedValue();
  const hook = renderHook(
    () => ({
      list: useTodoList(PROJECT),
      close: useCloseTodo(PROJECT),
      move: useMoveTodo(PROJECT),
      progress: useTodoProgress(PROJECT),
      claim: useClaimTodo(PROJECT),
    }),
    { wrapper },
  );
  return { client, ...hook };
}

const calls = (key: string) =>
  fetchMock.mock.calls.filter(([url, init]) => `${(init as RequestInit | undefined)?.method ?? "GET"} ${url}` === key);

const tasksOf = (data: TodoListResponse | null) => (data?.status === "ok" ? data.tasks : []);
const ids = (data: TodoListResponse | null) => tasksOf(data).map((t) => t.id);
const byId = (data: TodoListResponse | null, id: string) => tasksOf(data).find((t) => t.id === id)!;

describe("useTodoList", () => {
  it("close removes the todo at once and restores it on failure", async () => {
    const settle = pending(`POST /api/todo/${PROJECT}/tasks/b/close`);
    const { result, client } = setup();
    await waitFor(() => expect(ids(result.current.list.data)).toEqual(["a", "b", "c"]));
    expect(client.getQueryData(["todo", PROJECT])).toEqual(LIST);

    let closing!: Promise<unknown>;
    act(() => {
      closing = result.current.close.mutateAsync("b");
    });
    await waitFor(() => expect(ids(result.current.list.data)).toEqual(["a", "c"]));

    settle(json({ error: "Todoist is down" }, 502));
    await expect(closing).rejects.toThrow("Todoist is down");
    await waitFor(() => expect(ids(result.current.list.data)).toEqual(["a", "b", "c"]));
  });

  it("move patches the due day at once and restores it on failure", async () => {
    const settle = pending(`POST /api/todo/${PROJECT}/tasks/a/due`);
    const { result } = setup();
    await waitFor(() => expect(ids(result.current.list.data)).toEqual(["a", "b", "c"]));

    let moving!: Promise<unknown>;
    act(() => {
      moving = result.current.move.mutateAsync({ id: "a", day: "today" });
    });
    await waitFor(() => expect(byId(result.current.list.data, "a").due?.date).toBe(TODAY));
    expect(bucketOf(byId(result.current.list.data, "a"), TODAY)).toBe("today");
    const body = JSON.parse(String((fetchMock.mock.calls.at(-1)![1] as RequestInit).body));
    expect(body).toEqual({ day: "today" });

    settle(json({ error: "Todoist refused the date" }, 409));
    await expect(moving).rejects.toThrow("Todoist refused the date");
    await waitFor(() => expect(byId(result.current.list.data, "a").due?.date).toBe("2020-01-01"));
    expect(bucketOf(byId(result.current.list.data, "a"), TODAY)).toBe("overdue");
  });

  it("move keeps the time of day and drops the date on none", async () => {
    routes[`POST /api/todo/${PROJECT}/tasks/b/due`] = () => new Response(null, { status: 204 });
    routes[`POST /api/todo/${PROJECT}/tasks/a/due`] = () => new Response(null, { status: 204 });
    const { result } = setup();
    await waitFor(() => expect(ids(result.current.list.data)).toEqual(["a", "b", "c"]));

    await act(async () => {
      await result.current.move.mutateAsync({ id: "b", day: "tomorrow" });
    });
    // The cache notifies its observers on the next tick.
    await waitFor(() => expect(bucketOf(byId(result.current.list.data, "b"), TODAY)).toBe("tomorrow"));
    const moved = byId(result.current.list.data, "b");
    expect(moved.due?.time).toBe("09:30");
    expect(moved.due?.date.endsWith("T09:30:00")).toBe(true);

    await act(async () => {
      await result.current.move.mutateAsync({ id: "a", day: "none" });
    });
    await waitFor(() => expect(byId(result.current.list.data, "a").due).toBeUndefined());
  });

  it("move to none ends the recurrence of a recurring todo", async () => {
    const R = task({ id: "r", recurring: true, due: { date: "2020-01-01", isOverdue: true, isToday: false } });
    routes[`GET /api/todo/${PROJECT}`] = () => json({ ...LIST, tasks: [R] });
    const settle = pending(`POST /api/todo/${PROJECT}/tasks/r/due`);
    const { result } = setup();
    await waitFor(() => expect(ids(result.current.list.data)).toEqual(["r"]));

    act(() => {
      result.current.move.mutate({ id: "r", day: "none", dropRecurrence: true });
    });
    await waitFor(() => expect(byId(result.current.list.data, "r").due).toBeUndefined());
    expect(byId(result.current.list.data, "r").recurring).toBe(false);

    settle(new Response(null, { status: 204 }));
    await waitFor(() => expect(result.current.move.isSuccess).toBe(true));
  });

  it("progress toggles the in-progress label at once", async () => {
    const settleOn = pending(`POST /api/todo/${PROJECT}/tasks/c/progress`);
    const { result } = setup();
    await waitFor(() => expect(ids(result.current.list.data)).toEqual(["a", "b", "c"]));
    const labels = () => byId(result.current.list.data, "c").labels.map((l) => l.name);

    let on!: Promise<unknown>;
    act(() => {
      on = result.current.progress.mutateAsync({ id: "c", on: true });
    });
    await waitFor(() => expect(labels()).toEqual(["urgent", "in-progress"]));
    expect(JSON.parse(String((fetchMock.mock.calls.at(-1)![1] as RequestInit).body))).toEqual({ on: true });
    settleOn(new Response(null, { status: 204 }));
    await act(async () => {
      await on;
    });
    await new Promise((r) => setTimeout(r, 0));
    expect(labels()).toEqual(["urgent", "in-progress"]);

    const settleOff = pending(`POST /api/todo/${PROJECT}/tasks/c/progress`);
    let off!: Promise<unknown>;
    act(() => {
      off = result.current.progress.mutateAsync({ id: "c", on: false });
    });
    await waitFor(() => expect(labels()).toEqual(["urgent"]));
    settleOff(json({ error: "Todoist is down" }, 502));
    await expect(off).rejects.toThrow("Todoist is down");
    await waitFor(() => expect(labels()).toEqual(["urgent", "in-progress"]));
  });

  it("claim posts the claim, marks the todo pending, and refetches the list once it settles", async () => {
    const settleOk = pending(`POST /api/todo/${PROJECT}/tasks/c/claim`);
    const { result, client } = setup();
    await waitFor(() => expect(ids(result.current.list.data)).toEqual(["a", "b", "c"]));

    let claimed!: Promise<unknown>;
    act(() => {
      claimed = result.current.claim.claim("c");
    });
    // Not optimistic: the row stays as it is and is marked pending until the server answers.
    await waitFor(() => expect(result.current.claim.claiming).toEqual(["c"]));
    expect(calls(`POST /api/todo/${PROJECT}/tasks/c/claim`)).toHaveLength(1);
    expect(result.current.list.data).toEqual(LIST);
    expect(client.invalidateQueries).not.toHaveBeenCalled();

    settleOk(new Response(null, { status: 204 }));
    await act(async () => {
      await claimed;
    });
    await waitFor(() => expect(result.current.claim.claiming).toEqual([]));
    expect(client.invalidateQueries).toHaveBeenCalledWith({ queryKey: ["todo", PROJECT] });
  });

  it("a refused claim rejects with the reason and leaves the row unchanged", async () => {
    routes[`POST /api/todo/${PROJECT}/tasks/c/claim`] = () => json({ error: "not a group todo" }, 409);
    routes[`POST /api/todo/${PROJECT}/tasks/a/claim`] = () => json({ error: "gone" }, 404);
    const { result } = setup();
    await waitFor(() => expect(ids(result.current.list.data)).toEqual(["a", "b", "c"]));

    await act(async () => {
      await expect(result.current.claim.claim("c")).rejects.toThrow("not a group todo");
      await expect(result.current.claim.claim("a")).rejects.toThrow(
        "The todo is no longer in this project's sections",
      );
    });
    expect(result.current.list.data).toEqual(LIST);
    expect(result.current.claim.claiming).toEqual([]);
  });

  it("a write with no key configured says so, not that the key was rejected", async () => {
    routes[`POST /api/todo/${PROJECT}/tasks/a/close`] = () => json({ status: "unconfigured" }, 401);
    routes[`POST /api/todo/${PROJECT}/tasks/b/close`] = () => json({ status: "rejected" }, 401);
    const { result } = setup();
    await waitFor(() => expect(ids(result.current.list.data)).toEqual(["a", "b", "c"]));

    await act(async () => {
      await expect(result.current.close.mutateAsync("a")).rejects.toThrow(
        "No Todoist MCP with an API key is configured in this workspace.",
      );
      await expect(result.current.close.mutateAsync("b")).rejects.toThrow("The key was rejected");
    });
  });

  it("a write refused by the panel's own auth asks to sign in again, not that the key was rejected", async () => {
    // The panel auth middleware answers an expired panel session with this body.
    routes[`POST /api/todo/${PROJECT}/tasks/a/close`] = () => json({ error: "Unauthorized" }, 401);
    const { result } = setup();
    await waitFor(() => expect(ids(result.current.list.data)).toEqual(["a", "b", "c"]));

    await act(async () => {
      const failure = result.current.close.mutateAsync("a");
      await expect(failure).rejects.toThrow("The panel session expired — sign in again");
      await expect(failure).rejects.not.toThrow("The key was rejected");
    });
  });
});
