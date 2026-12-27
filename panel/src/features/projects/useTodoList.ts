import { useMemo } from "react";
import { useMutation, useMutationState, useQuery, useQueryClient, type QueryKey } from "@tanstack/react-query";
import type { TodoComment, TodoDay, TodoListResponse, TodoTask } from "../../../shared/api/todo";
import { IN_PROGRESS_LABEL } from "../../../shared/api/todo-labels";
import { ApiError } from "../../lib/api/client";
import { todoApi } from "../../lib/api/todo";
import { useOptimisticMutation } from "../../lib/query/useOptimisticMutation";
import { localISODate } from "../time/dateLocal";

export type { TodoComment, TodoListResponse, TodoTask } from "../../../shared/api/todo";

type OkList = Extract<TodoListResponse, { status: "ok" }>;

/** The cache key of a project's todo list; every todo mutation of the project patches it. */
export const todoKey = (project: string): QueryKey => ["todo", project];

/** The key closes run under, so a list can hide the todos still being closed. */
const closeKey = (project: string): QueryKey => [...todoKey(project), "close"];

const listQuery = (project: string) => ({
  queryKey: todoKey(project),
  queryFn: () => todoApi.list(project),
});

/** The ids of the project's todos whose close is in flight. */
function useClosingIds(project: string): string[] {
  return useMutationState({
    filters: { mutationKey: closeKey(project), status: "pending" },
    select: (mutation) => mutation.state.variables as string,
  });
}

/**
 * `list` without the todos being closed. A list read while a close is in flight (a refresh, or
 * a revisit of the project) may still hold the todo; it stays hidden until the close settles.
 */
function withoutClosing(list: TodoListResponse | undefined, closing: string[]): TodoListResponse | undefined {
  if (list?.status !== "ok" || closing.length === 0) return list;
  const tasks = list.tasks.filter((t) => !closing.includes(t.id));
  return tasks.length === list.tasks.length ? list : { ...list, tasks };
}

/**
 * The project's todo list, from the query cache under `["todo", project]`. A failed refresh keeps
 * the previous list and sets `error`, so the tab can show a Retry line over the rows it has.
 */
export function useTodoList(project: string) {
  const query = useQuery({ ...listQuery(project), enabled: Boolean(project) });
  const closing = useClosingIds(project);
  const data = useMemo(() => withoutClosing(query.data, closing), [query.data, closing]);
  const { refetch } = query;
  return {
    data: data ?? null,
    loading: query.isFetching,
    error: query.error ? messageOf(query.error) : null,
    refresh: refetch,
  };
}

/**
 * The project's todo count from its cached list, or `undefined` before one loaded. It never
 * fetches: the tab row shows the count once the Todo tab has loaded the list.
 */
export function useTodoCount(project: string | undefined): number | undefined {
  const { data } = useQuery({ ...listQuery(project ?? ""), enabled: false });
  const closing = useClosingIds(project ?? "");
  if (!project) return undefined;
  const list = withoutClosing(data, closing);
  return list?.status === "ok" ? list.tasks.length : undefined;
}

/** Applies `edit` to an ok list's tasks; any other answer is left alone. */
function editTasks(old: TodoListResponse | undefined, edit: (tasks: TodoTask[]) => TodoTask[]) {
  return old?.status === "ok" ? ({ ...old, tasks: edit(old.tasks) } satisfies OkList) : old;
}

const editTask = (old: TodoListResponse | undefined, id: string, edit: (task: TodoTask) => TodoTask) =>
  editTasks(old, (tasks) => tasks.map((t) => (t.id === id ? edit(t) : t)));

/** Runs `write`, rejecting with the reason as the tab says it. */
async function explained(write: Promise<void>, failure: (e: unknown) => string): Promise<void> {
  try {
    await write;
  } catch (e) {
    throw new Error(failure(e));
  }
}

/**
 * Closes a todo: its row leaves the cached list at once and comes back when the server refuses.
 * `mutateAsync` rejects with the reason, so the tab can alert it.
 */
export function useCloseTodo(project: string) {
  return useOptimisticMutation<TodoListResponse, string>({
    queryKey: todoKey(project),
    mutationKey: closeKey(project),
    mutationFn: (id) => explained(todoApi.close(project, id), taskFailure),
    patch: (old, id) => editTasks(old, (tasks) => tasks.filter((t) => t.id !== id)),
  });
}

export interface MoveTodo {
  id: string;
  day: TodoDay;
  /** Needed to remove the date of a recurring todo, which ends the recurrence. */
  dropRecurrence?: boolean;
}

/**
 * Moves a todo to a day (or removes its date): the cached due changes at once, so the todo sits
 * in its new column before the server answers, and returns when the server refuses.
 */
export function useMoveTodo(project: string) {
  return useOptimisticMutation<TodoListResponse, MoveTodo>({
    queryKey: todoKey(project),
    mutationKey: [...todoKey(project), "move"],
    mutationFn: ({ id, day, dropRecurrence }) =>
      explained(
        todoApi.due(project, id, dropRecurrence === undefined ? { day } : { day, dropRecurrence }),
        taskFailure,
      ),
    patch: (old, { id, day }) => editTask(old, id, (task) => movedTo(task, day)),
  });
}

export interface TodoProgress {
  id: string;
  /** Adds the `in-progress` label when true, removes it when false. */
  on: boolean;
}

/** Adds or removes a todo's `in-progress` label, in the cache at once. */
export function useTodoProgress(project: string) {
  return useOptimisticMutation<TodoListResponse, TodoProgress>({
    queryKey: todoKey(project),
    mutationKey: [...todoKey(project), "progress"],
    mutationFn: ({ id, on }) => explained(todoApi.progress(project, id, { on }), taskFailure),
    patch: (old, { id, on }) =>
      editTask(old, id, (task) => {
        const has = task.labels.some((l) => l.name === IN_PROGRESS_LABEL);
        if (on === has) return task;
        const labels = on
          ? [...task.labels, { name: IN_PROGRESS_LABEL }]
          : task.labels.filter((l) => l.name !== IN_PROGRESS_LABEL);
        return { ...task, labels };
      }),
  });
}

/** The key claims run under, so a card can tell its claim is in flight. */
const claimKey = (project: string): QueryKey => [...todoKey(project), "claim"];

/**
 * Claims a group todo for the project. Not optimistic: the row stays as it is while the claim is
 * pending (`claiming` holds its id), and the list is refetched once the claim settles, so the
 * server's rename decides how the row looks. `claim` rejects with the reason, so the tab can alert it.
 */
export function useClaimTodo(project: string) {
  const client = useQueryClient();
  const { mutateAsync } = useMutation<void, Error, string>({
    mutationKey: claimKey(project),
    mutationFn: (id) => explained(todoApi.claim(project, id), taskFailure),
    onSettled: () => client.invalidateQueries({ queryKey: todoKey(project) }),
  });
  const claiming = useMutationState({
    filters: { mutationKey: claimKey(project), status: "pending" },
    select: (mutation) => mutation.state.variables as string,
  });
  return { claim: mutateAsync, claiming };
}

/**
 * `task` as the server will list it after a move to `day`: today or tomorrow on the local clock,
 * keeping the time of day (as a floating local datetime) and the recurrence; `none` drops the
 * date and with it the recurrence.
 */
function movedTo(task: TodoTask, day: TodoDay): TodoTask {
  if (day === "none") return { ...task, due: undefined, recurring: false };
  const at = new Date();
  if (day === "tomorrow") at.setDate(at.getDate() + 1);
  const date = localISODate(at);
  const time = task.due?.time;
  return {
    ...task,
    due: {
      ...task.due,
      date: time ? `${date}T${time}:00` : date,
      isOverdue: false,
      isToday: day === "today",
    },
  };
}

function messageOf(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** What the Todo tab says when the workspace has no Todoist key. */
export const TODO_UNCONFIGURED = "No Todoist MCP with an API key is configured in this workspace.";

/**
 * Why a task write failed, as the tab says it; a 409 keeps the server's reason. A 401 is no key at
 * all (`{ status: "unconfigured" }`), a key Todoist refused (`{ status: "rejected" }`), or any
 * other body — the panel's own auth refusing an expired panel session (`{ error: "Unauthorized" }`).
 */
function taskFailure(e: unknown): string {
  if (e instanceof ApiError && e.status === 401) {
    const body = e.body as { status?: unknown } | null;
    if (body?.status === "unconfigured") return TODO_UNCONFIGURED;
    if (body?.status === "rejected") return "The key was rejected";
    return "The panel session expired — sign in again";
  }
  if (e instanceof ApiError && e.status === 404) return "The todo is no longer in this project's sections";
  return messageOf(e);
}

/** A todo's comments, read-only. */
export function fetchTodoComments(projectName: string, id: string): Promise<TodoComment[]> {
  return todoApi.comments(projectName, id);
}
