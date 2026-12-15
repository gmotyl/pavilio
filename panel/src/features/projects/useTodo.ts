import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { ApiError, apiGet, apiPost } from "../../lib/api/client";

/** One todo row as `GET /api/todo/:project` sends it; the title is already prefix-stripped. */
export interface TodoTask {
  id: string;
  title: string;
  description: string;
  due?: { date: string; isOverdue: boolean; isToday: boolean };
  /** UI numbering: 1 is the highest. */
  priority: 1 | 2 | 3 | 4;
  commentCount: number;
  /** The Todoist section the task was read from. */
  section: string;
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
  const [data, setData] = useState<TodoListResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Only the latest request may land.
  const latest = useRef(0);
  // The project the current `data` was loaded for: on a project switch the old list is still
  // in state for one render, and its count must not land under the new project.
  const listProject = useRef<string | null>(null);
  // Closes in flight: any list that lands meanwhile was read before the close went through.
  const closing = useRef(new Set<string>());
  // Closed ids, each with the last request number issued before its close succeeded: a list from
  // one of those requests was read before the close and must not bring the row back.
  const closed = useRef(new Map<string, number>());

  const refresh = useCallback(async () => {
    const id = ++latest.current;
    if (!projectName) return;
    const current = () => latest.current === id;
    // Whether this list predates a close of `taskId` made this session.
    const staleClosed = (taskId: string) => {
      if (closing.current.has(taskId)) return true;
      const before = closed.current.get(taskId);
      return before !== undefined && id <= before;
    };
    setLoading(true);
    try {
      const res = await apiGet<TodoListResponse>(`/api/todo/${encodeURIComponent(projectName)}`);
      if (!current()) return;
      const list = res.status === "ok" ? { ...res, tasks: res.tasks.filter((t) => !staleClosed(t.id)) } : res;
      listProject.current = projectName;
      setData(list);
      setError(null);
      publishCount(projectName, list.status === "ok" ? list.tasks.length : undefined);
    } catch (e) {
      if (current()) setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (current()) setLoading(false);
    }
  }, [projectName]);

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
      setData((prev) => (prev?.status === "ok" ? { ...prev, tasks: prev.tasks.filter((t) => t.id !== id) } : prev));
      const closingIds = closing.current;
      closingIds.add(id);
      try {
        await apiPost<void>(
          `/api/todo/${encodeURIComponent(projectName)}/tasks/${encodeURIComponent(id)}/close`,
        );
        closingIds.delete(id);
        // Only this project's bookkeeping: after a switch the sets were replaced.
        if (closingIds === closing.current) closed.current.set(id, latest.current);
      } catch (e) {
        closingIds.delete(id);
        // Not into another project's list (switched meanwhile), and not twice (a refresh brought it back).
        const sameProject = listProject.current === projectName;
        setData((prev) => {
          if (!sameProject || prev?.status !== "ok" || prev.tasks.some((t) => t.id === id)) return prev;
          const tasks = [...prev.tasks];
          tasks.splice(Math.min(index, tasks.length), 0, removed);
          return { ...prev, tasks };
        });
        throw new Error(closeFailure(e));
      }
    },
    [data, projectName],
  );

  // The tab count follows the rows: an optimistic close lowers it, a rollback restores it.
  useEffect(() => {
    if (data?.status === "ok" && listProject.current === projectName) publishCount(projectName, data.tasks.length);
  }, [data, projectName]);

  useEffect(() => {
    // Another project's list must never show under this one.
    listProject.current = null;
    closing.current = new Set();
    closed.current = new Map();
    setData(null);
    setError(null);
    refresh();
  }, [refresh]);

  return { data, loading, error, refresh, close };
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
