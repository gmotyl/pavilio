import { localISODate } from "../dateLocal.js";
import { taskUrl } from "./convention.js";

/**
 * The todo provider seam and its Todoist implementation (REST API v1).
 * The key is sent only in the Authorization header and never appears in a
 * thrown message.
 */

const BASE = "https://api.todoist.com/api/v1";

/** Todoist rejected the key (401). */
export class TodoAuthError extends Error {}

export interface TodoTask {
  id: string;
  title: string;
  description: string;
  due?: { date: string; isOverdue: boolean; isToday: boolean };
  /** UI numbering, 1 = highest (API priority 4). */
  priority: 1 | 2 | 3 | 4;
  commentCount: number;
  section: string;
  url: string;
}

export interface TodoComment {
  author?: string;
  postedAt: string;
  content: string;
}

export interface TodoProvider {
  /** The id of the project with this exact name, or null when there is none. Creates nothing. */
  findProject(name: string): Promise<string | null>;
  /** The id of the project with this exact name, created when missing. */
  ensureProject(name: string): Promise<string>;
  /** The id of the section with this exact name, created when missing. */
  ensureSection(projectId: string, name: string): Promise<string>;
  listSections(projectId: string): Promise<{ id: string; name: string }[]>;
  /** Open tasks of these sections, raw titles, in Todoist order (section by section). */
  listTasks(projectId: string, sectionIds: string[]): Promise<TodoTask[]>;
  closeTask(id: string): Promise<void>;
  listComments(taskId: string): Promise<TodoComment[]>;
}

interface Named {
  id: string;
  name: string;
}

interface ApiTask {
  id: string;
  content: string;
  description?: string;
  priority?: number;
  due?: { date: string } | null;
  note_count?: number;
  section_id?: string | null;
}

interface ApiComment {
  content: string;
  posted_at: string;
  posted_uid?: string | null;
}

interface Page<T> {
  results: T[];
  next_cursor?: string | null;
}

function scrub(message: string, key: string): string {
  return key ? message.split(key).join("***") : message;
}

function uiPriority(api: number | undefined): 1 | 2 | 3 | 4 {
  switch (api) {
    case 4:
      return 1;
    case 3:
      return 2;
    case 2:
      return 3;
    default:
      return 4;
  }
}

export function todoistProvider(
  key: string,
  fetchImpl: typeof fetch = fetch,
  now: () => Date = () => new Date(),
): TodoProvider {
  async function request<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
    const headers: Record<string, string> = { Authorization: `Bearer ${key}` };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    let res: Response;
    try {
      res = await fetchImpl(`${BASE}${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      throw new Error(scrub(`Todoist ${method} ${path} failed: ${reason}`, key));
    }
    if (res.status === 401) throw new TodoAuthError("Todoist rejected the API key");
    if (!res.ok) throw new Error(scrub(`Todoist ${method} ${path} failed with status ${res.status}`, key));
    if (res.status === 204) return undefined as T;
    const text = await res.text();
    return (text ? JSON.parse(text) : undefined) as T;
  }

  async function listAll<T>(path: string, params: Record<string, string>): Promise<T[]> {
    const out: T[] = [];
    let cursor: string | null | undefined = null;
    do {
      const query = new URLSearchParams(params);
      if (cursor) query.set("cursor", cursor);
      const page: Page<T> = await request<Page<T>>("GET", `${path}?${query.toString()}`);
      out.push(...(page.results ?? []));
      cursor = page.next_cursor;
    } while (cursor);
    return out;
  }

  /** Section names learned from listSections / ensureSection, keyed by id. */
  const sectionNames = new Map<string, string>();

  async function listSections(projectId: string): Promise<Named[]> {
    const sections = (await listAll<Named>("/sections", { project_id: projectId })).map((s) => ({
      id: s.id,
      name: s.name,
    }));
    for (const s of sections) sectionNames.set(s.id, s.name);
    return sections;
  }

  function toTask(t: ApiTask): TodoTask {
    const task: TodoTask = {
      id: t.id,
      title: t.content,
      description: t.description ?? "",
      priority: uiPriority(t.priority),
      commentCount: t.note_count ?? 0,
      section: (t.section_id && sectionNames.get(t.section_id)) ?? "",
      url: taskUrl(t.id),
    };
    if (t.due?.date) {
      const day = t.due.date.slice(0, 10);
      const today = localISODate(now());
      task.due = { date: t.due.date, isOverdue: day < today, isToday: day === today };
    }
    return task;
  }

  async function findProject(name: string): Promise<string | null> {
    return (await listAll<Named>("/projects", {})).find((p) => p.name === name)?.id ?? null;
  }

  return {
    findProject,

    async ensureProject(name) {
      const existing = await findProject(name);
      if (existing) return existing;
      return (await request<Named>("POST", "/projects", { name })).id;
    },

    async ensureSection(projectId, name) {
      const existing = (await listSections(projectId)).find((s) => s.name === name);
      if (existing) return existing.id;
      const created = await request<Named>("POST", "/sections", { name, project_id: projectId });
      sectionNames.set(created.id, name);
      return created.id;
    },

    listSections,

    async listTasks(projectId, sectionIds) {
      if (sectionIds.some((id) => !sectionNames.has(id))) await listSections(projectId);
      const tasks: TodoTask[] = [];
      for (const sectionId of sectionIds) {
        const page = await listAll<ApiTask>("/tasks", { project_id: projectId, section_id: sectionId });
        tasks.push(...page.map(toTask));
      }
      return tasks;
    },

    async closeTask(id) {
      await request<void>("POST", `/tasks/${encodeURIComponent(id)}/close`);
    },

    async listComments(taskId) {
      const comments = await listAll<ApiComment>("/comments", { task_id: taskId });
      return comments.map((c) => ({
        ...(c.posted_uid ? { author: c.posted_uid } : {}),
        postedAt: c.posted_at,
        content: c.content,
      }));
    },
  };
}
