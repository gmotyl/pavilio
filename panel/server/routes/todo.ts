import { Router, type Response } from "express";
import type { TodoCommentsResponse, TodoListResponse } from "../../shared/api/todo.js";
import { isProjectDir } from "../lib/project-dir.js";
import { projectGroup } from "../lib/projects/group.js";
import {
  TODO_PROJECT,
  matchesPrefix,
  projectUrl,
  readSections,
  stripPrefix,
  todoSection,
} from "../lib/todo/convention.js";
import { readTodoKey } from "../lib/todo/mcpKey.js";
import {
  TodoAuthError,
  compareTodos,
  todoistProvider,
  type TodoProvider,
} from "../lib/todo/provider.js";

/**
 * The project Todo tab API, per the pavilio-todo convention. The Todoist key is
 * read from the workspace MCP config on every request and never serialised.
 *
 *   GET  /:project                      → { status: "ok", writeSection, sectionUrl, sections, tasks, warning? }
 *                                          | { status: "unconfigured" | "rejected" }
 *   POST /:project/tasks/:id/close      → 204 | 404 (not in the read set) | 401 { status: "rejected" }
 *   GET  /:project/tasks/:id/comments   → TodoComment[] | 404
 *
 * Task routes only look the Todoist project up; they never create anything.
 */

export type TodoProviderFactory = (key: string) => TodoProvider;

export interface TodoRouterOptions {
  workspaceRoot: string;
  projectsDir: string;
  providerFactory?: TodoProviderFactory;
}

/** The `ok` list answer without its status; `sectionUrl` is what "Open section in Todoist" opens. */
type ReadSet = Omit<Extract<TodoListResponse, { status: "ok" }>, "status">;

/** A read set and the id of the Todoist project it was read from. */
interface Loaded {
  projectId: string;
  set: ReadSet;
}

/**
 * The project's todos: prefix-matching open tasks from its read sections, titles
 * stripped, sorted by due date then priority (compareTodos). With `ensureWrite`,
 * the Todoist project and write section are created
 * when missing (a section failure becomes a warning); without it nothing is
 * created and a missing Todoist project yields null. Read sections that do not
 * exist are skipped.
 */
async function loadReadSet(
  provider: TodoProvider,
  project: string,
  group: string | null,
  ensureWrite: true,
): Promise<Loaded>;
async function loadReadSet(
  provider: TodoProvider,
  project: string,
  group: string | null,
  ensureWrite: false,
): Promise<Loaded | null>;
async function loadReadSet(
  provider: TodoProvider,
  project: string,
  group: string | null,
  ensureWrite: boolean,
): Promise<Loaded | null> {
  const writeSection = todoSection(project, group);
  const sections = readSections(project, group);
  const projectId = ensureWrite
    ? await provider.ensureProject(TODO_PROJECT)
    : await provider.findProject(TODO_PROJECT);
  if (projectId === null) return null;
  let warning: string | undefined;
  // One section listing per request: the write section is ensured only when it is missing.
  const ids = new Map((await provider.listSections(projectId)).map((s) => [s.name, s.id]));
  if (ensureWrite && !ids.has(writeSection)) {
    try {
      ids.set(writeSection, await provider.ensureSection(projectId, writeSection));
    } catch (err) {
      if (err instanceof TodoAuthError) throw err;
      warning = `Could not create section "${writeSection}" in Todoist project ${TODO_PROJECT}`;
    }
  }
  const present = sections.filter((name) => ids.has(name));
  const raw = present.length
    ? await provider.listTasks(projectId, present.map((name) => ids.get(name)!))
    : [];
  const tasks = raw
    .filter((t) => matchesPrefix(t.title, project))
    .map((t) => ({ ...t, title: stripPrefix(t.title, project) }))
    .sort(compareTodos);
  return {
    projectId,
    set: { writeSection, sectionUrl: projectUrl(projectId), sections, tasks, ...(warning ? { warning } : {}) },
  };
}

/** A provider failure as a response, with the key scrubbed from any message. */
function sendFailure(res: Response, err: unknown, key: string, authStatus: number): void {
  if (err instanceof TodoAuthError) {
    res.status(authStatus).json({ status: "rejected" });
    return;
  }
  const message = (err instanceof Error ? err.message : String(err)).split(key).join("***");
  res.status(502).json({ error: message });
}

export function createTodoRouter(options: TodoRouterOptions): Router {
  const { workspaceRoot, projectsDir } = options;
  const factory = options.providerFactory ?? ((key: string) => todoistProvider(key));
  const router = Router();

  /** The project's group, or undefined when it is not a live project (after answering 404). */
  function resolveProject(project: string, res: Response): { group: string | null } | undefined {
    if (!isProjectDir(projectsDir, project)) {
      res.status(404).json({ error: `Unknown project: ${project}` });
      return undefined;
    }
    return { group: projectGroup(projectsDir, project) };
  }

  router.get("/:project", async (req, res) => {
    const { project } = req.params;
    const found = resolveProject(project, res);
    if (!found) return;
    const key = readTodoKey(workspaceRoot);
    if (!key) return res.json({ status: "unconfigured" } satisfies TodoListResponse);
    try {
      const { set } = await loadReadSet(factory(key), project, found.group, true);
      res.json({ status: "ok", ...set } satisfies TodoListResponse);
    } catch (err) {
      sendFailure(res, err, key, 200);
    }
  });

  /** Runs `action` on a task of the project's read set; 404 for any other task. */
  function taskRoute(
    action: (provider: TodoProvider, id: string, projectId: string, res: Response) => Promise<void>,
  ) {
    return async (req: { params: Record<string, string> }, res: Response) => {
      const { project, id } = req.params;
      const found = resolveProject(project, res);
      if (!found) return;
      const key = readTodoKey(workspaceRoot);
      if (!key) return void res.status(401).json({ status: "unconfigured" });
      try {
        const provider = factory(key);
        const loaded = await loadReadSet(provider, project, found.group, false);
        if (!loaded?.set.tasks.some((t) => t.id === id)) {
          return void res.status(404).json({ error: `Task ${id} is not a todo of ${project}` });
        }
        await action(provider, id, loaded.projectId, res);
      } catch (err) {
        sendFailure(res, err, key, 401);
      }
    };
  }

  router.post(
    "/:project/tasks/:id/close",
    taskRoute(async (provider, id, _projectId, res) => {
      await provider.closeTask(id);
      res.status(204).end();
    }),
  );

  router.get(
    "/:project/tasks/:id/comments",
    taskRoute(async (provider, id, projectId, res) => {
      res.json((await provider.listComments(id, projectId)) satisfies TodoCommentsResponse);
    }),
  );

  return router;
}
