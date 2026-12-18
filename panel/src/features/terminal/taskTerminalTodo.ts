import type { QueryClient } from "@tanstack/react-query";
import type { TodoLink } from "../../../shared/api/terminal";
import { todoApi } from "../../lib/api/todo";
import { alerts } from "../alerts/store";
import { todoKey, type TodoListResponse } from "../projects/useTodoList";

/** What closing a task terminal does to its todo: complete it, or only drop `in-progress`. */
export type TaskTodoChoice = "close" | "clear";

/**
 * The todo's title for a task terminal: from the project's cached todo list when the Todo tab
 * has loaded it, else the session name, which Run, Grill and Ask derive from the title (Grill
 * prefixes `🔥 `, Ask `💡 `; Ask sessions started before that rename still carry `? `, so it is
 * stripped too). A renamed session or an unvisited Todo tab therefore shows the session's name.
 */
export function taskTodoTitle(client: QueryClient | undefined, todo: TodoLink, sessionName: string): string {
  const list = client?.getQueryData<TodoListResponse>(todoKey(todo.project));
  const task = list?.status === "ok" ? list.tasks.find((t) => t.id === todo.taskId) : undefined;
  return task?.title ?? sessionName.replace(/^(?:💡|🔥|\?) /u, "");
}

/**
 * Writes `choice` to the todo of a task terminal being closed. Never rejects: the terminal
 * closes either way, so a failed write only raises an alert naming the todo. The project's
 * todo list is refreshed afterwards (when a query cache is at hand) so an open Todo tab shows
 * the outcome.
 */
export async function settleTaskTodo(
  todo: TodoLink,
  title: string,
  choice: TaskTodoChoice,
  client?: QueryClient,
): Promise<void> {
  try {
    if (choice === "close") await todoApi.close(todo.project, todo.taskId);
    else await todoApi.progress(todo.project, todo.taskId, { on: false });
  } catch (err) {
    const what = choice === "close" ? `Couldn't close the todo "${title}"` : `Couldn't clear in progress on "${title}"`;
    alerts.error(what, {
      detail: `The terminal was closed. ${err instanceof Error ? err.message : String(err)}`,
      project: todo.project,
    });
  } finally {
    void client?.invalidateQueries({ queryKey: todoKey(todo.project) });
  }
}
