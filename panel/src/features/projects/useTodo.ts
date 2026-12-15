import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { apiGet } from "../../lib/api/client";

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

/** `GET /api/todo/:project`. */
export type TodoListResponse =
  | { status: "ok"; writeSection: string; sections: string[]; tasks: TodoTask[]; warning?: string }
  | { status: "unconfigured" }
  | { status: "rejected" };

/**
 * The prompt the required-integration notice offers to paste into an agent.
 * Kept word for word identical to the one in `skills/pavilio-todo/SKILL.md`.
 */
export const TODOIST_SETUP_PROMPT =
  'Add the Todoist MCP server to this workspace: in .mcp.json add a "todoist" server running ' +
  "`npx -y @doist/todoist-ai` with env TODOIST_API_KEY, and the same server in the mcp block of " +
  "opencode.json. Ask me for the API key (Todoist → Settings → Integrations → Developer) and do not " +
  "print it back. Then tell me to restart the agent and reload the panel.";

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

  const refresh = useCallback(async () => {
    const id = ++latest.current;
    if (!projectName) return;
    const current = () => latest.current === id;
    setLoading(true);
    try {
      const res = await apiGet<TodoListResponse>(`/api/todo/${encodeURIComponent(projectName)}`);
      if (!current()) return;
      setData(res);
      setError(null);
      publishCount(projectName, res.status === "ok" ? res.tasks.length : undefined);
    } catch (e) {
      if (current()) setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (current()) setLoading(false);
    }
  }, [projectName]);

  useEffect(() => {
    // Another project's list must never show under this one.
    setData(null);
    setError(null);
    refresh();
  }, [refresh]);

  return { data, loading, error, refresh };
}
