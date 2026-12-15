import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { ApiError, apiGet, apiPost } from "../../lib/api/client";

/** One todo row as `GET /api/todo/:project` sends it; the title is already prefix-stripped. */
export interface TodoTask {
  id: string;
  title: string;
  description: string;
  /** `time` (local `HH:MM`) is present only when the due has a time of day. */
  due?: { date: string; time?: string; isOverdue: boolean; isToday: boolean };
  /** UI numbering: 1 is the highest. */
  priority: 1 | 2 | 3 | 4;
  commentCount: number;
  /** The Todoist section the task was read from. */
  section: string;
  /** Todoist labels; `color` is a hex value, absent when Todoist gave none. */
  labels: { name: string; color?: string }[];
  url: string;
}

/** One comment as `GET /api/todo/:project/tasks/:id/comments` sends it. */
export interface TodoComment {
  /** The author's name, absent when Todoist could not resolve it. */
  author?: string;
  postedAt: string;
  content: string;
}

/** `GET /api/todo/:project`. */
export type TodoListResponse =
  | {
      status: "ok";
      writeSection: string;
      /** The Todoist link for the write section (its Todoist project). */
      sectionUrl: string;
      sections: string[];
      tasks: TodoTask[];
      warning?: string;
    }
  | { status: "unconfigured" }
  | { status: "rejected" };

// The last listed count per project. The tab row reads it, so the count shows without a second
// Todoist request: it appears once the Todo tab has loaded the list.
const counts = new Map<string, number>();
const listeners = new Set<() => void>();

function publishCount(project: string, count: number | undefined) {
  if (counts.get(project) === count) return;
  if (count === undefined) counts.delete(project);
  else counts.set(project, count);
  listeners.forEach((l) => l());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The project's todo count from its last loaded list, or `undefined` before one loaded. */
export function useTodoCount(project: string | undefined): number | undefined {
  return useSyncExternalStore(subscribe, () => (project ? counts.get(project) : undefined));
}

/**
 * The project's todo list. Loads on mount and on `refresh`. A failed refresh keeps the previous
 * list and sets `error`, so the tab can show a Retry line over the rows it already has.
 */
export function useTodo(projectName: string) {
  // Each list and error is stored with the project it belongs to. On a project switch the old
  // ones are still in state until the reset effect runs; returning them only when they match
  // `projectName` keeps that first render from showing (or launching) another project's rows.
  const [stored, setStored] = useState<{ project: string; list: TodoListResponse } | null>(null);
  const [loading, setLoading] = useState(false);
  const [storedError, setStoredError] = useState<{ project: string; message: string } | null>(null);
  // Only the latest request may land.
  const latest = useRef(0);
  // Close bookkeeping per project, kept across project switches: a close still pending when the
  // user leaves and comes back must still hide (and, once done, drop) its row.
  const bookkeeping = useRef(new Map<string, CloseBookkeeping>());
  const booksOf = useCallback((project: string) => {
    let books = bookkeeping.current.get(project);
    if (!books) {
      books = { closing: new Set(), closed: new Map() };
      bookkeeping.current.set(project, books);
    }
    return books;
  }, []);

  const mine = stored?.project === projectName;
  const data = mine ? stored.list : null;
  const error = storedError?.project === projectName ? storedError.message : null;

  const refresh = useCallback(async () => {
    const id = ++latest.current;
    if (!projectName) return;
    const current = () => latest.current === id;
    const { closing, closed } = booksOf(projectName);
    // Whether this list predates a close of `taskId` made this session.
    const staleClosed = (taskId: string) => {
      if (closing.has(taskId)) return true;
      const before = closed.get(taskId);
      return before !== undefined && id <= before;
    };
    setLoading(true);
    try {
      const res = await apiGet<TodoListResponse>(`/api/todo/${encodeURIComponent(projectName)}`);
      if (!current()) return;
      const list = res.status === "ok" ? { ...res, tasks: res.tasks.filter((t) => !staleClosed(t.id)) } : res;
      setStored({ project: projectName, list });
      setStoredError(null);
      publishCount(projectName, list.status === "ok" ? list.tasks.length : undefined);
    } catch (e) {
      if (current()) setStoredError({ project: projectName, message: e instanceof Error ? e.message : String(e) });
    } finally {
      if (current()) setLoading(false);
    }
  }, [booksOf, projectName]);

  /** Applies `edit` to this project's ok list; any other stored list is left alone. */
  const editList = useCallback(
    (edit: (list: Extract<TodoListResponse, { status: "ok" }>) => TodoListResponse) =>
      setStored((prev) =>
        prev?.project === projectName && prev.list.status === "ok" ? { ...prev, list: edit(prev.list) } : prev,
      ),
    [projectName],
  );

  /**
   * Closes a todo optimistically: the row leaves the list at once and comes back in its
   * place when the server refuses. Rejects with the reason so the tab can alert it.
   */
  const close = useCallback(
    async (id: string) => {
      const before = data;
      if (before?.status !== "ok") return;
      const index = before.tasks.findIndex((t) => t.id === id);
      if (index < 0) return;
      const removed = before.tasks[index]!;
      editList((list) => ({ ...list, tasks: list.tasks.filter((t) => t.id !== id) }));
      const { closing, closed } = booksOf(projectName);
      closing.add(id);
      try {
        await apiPost<void>(
          `/api/todo/${encodeURIComponent(projectName)}/tasks/${encodeURIComponent(id)}/close`,
        );
        closing.delete(id);
        closed.set(id, latest.current);
        // A list loaded after a switch away and back may hold the row again: drop it (editList only
        // touches this project's list, and the tab count follows the rows).
        editList((list) =>
          list.tasks.some((t) => t.id === id) ? { ...list, tasks: list.tasks.filter((t) => t.id !== id) } : list,
        );
      } catch (e) {
        closing.delete(id);
        // Not into another project's list (editList checks the owner), and not twice (a refresh brought it back).
        editList((list) => {
          if (list.tasks.some((t) => t.id === id)) return list;
          const tasks = [...list.tasks];
          tasks.splice(Math.min(index, tasks.length), 0, removed);
          return { ...list, tasks };
        });
        throw new Error(closeFailure(e));
      }
    },
    [booksOf, data, editList, projectName],
  );

  // The tab count follows the rows: an optimistic close lowers it, a rollback restores it.
  useEffect(() => {
    if (data?.status === "ok") publishCount(projectName, data.tasks.length);
  }, [data, projectName]);

  useEffect(() => {
    // A fresh project starts with no list of its own; its close bookkeeping is kept per project.
    setStored(null);
    setStoredError(null);
    refresh();
  }, [refresh]);

  // Until this project's list lands, the hook reads as loading.
  return { data, loading: loading || (!mine && Boolean(projectName) && !error), error, refresh, close };
}

/** One project's closes: those in flight, and those done with the last request number issued
 * before each succeeded (a list from one of those requests was read before the close). */
interface CloseBookkeeping {
  closing: Set<string>;
  closed: Map<string, number>;
}

/** Why a close failed, as the alert says it. */
function closeFailure(e: unknown): string {
  if (e instanceof ApiError && e.status === 401) return "The key was rejected";
  if (e instanceof ApiError && e.status === 404) return "The todo is no longer in this project's sections";
  return e instanceof Error ? e.message : String(e);
}

/** A todo's comments, read-only. */
export function fetchTodoComments(projectName: string, id: string): Promise<TodoComment[]> {
  return apiGet<TodoComment[]>(
    `/api/todo/${encodeURIComponent(projectName)}/tasks/${encodeURIComponent(id)}/comments`,
  );
}
