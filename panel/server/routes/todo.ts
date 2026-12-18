import { Router, type Response } from "express";
import {
  dueBody,
  progressBody,
  type TodoCommentsResponse,
  type TodoListResponse,
  type TodoTask,
} from "../../shared/api/todo.js";
import { parseBody } from "../lib/api/parse-body.js";
import { localISODate } from "../lib/dateLocal.js";
import { createKeyedSerial } from "../lib/keyedSerial.js";
import { isProjectDir, liveProjectNames } from "../lib/project-dir.js";
import { projectGroup } from "../lib/projects/group.js";
import {
  TODO_PROJECT,
  projectUrl,
  readSections,
  stripPrefix,
  todoScope,
  todoSection,
} from "../lib/todo/convention.js";
import { readTodoKey } from "../lib/todo/mcpKey.js";
import {
  IN_PROGRESS_LABEL,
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
 *   POST /:project/tasks/:id/close      → 204 | 404 (not in the read set)
 *   GET  /:project/tasks/:id/comments   → TodoComment[] | 404
 *   POST /:project/tasks/:id/due        { day, dropRecurrence? } → 204 | 400 | 404
 *                                          | 409 (`none` on a recurring todo without dropRecurrence)
 *   POST /:project/tasks/:id/progress   { on } → 204 | 400 | 404
 *   POST /:project/tasks/:id/claim      → 204 (renamed to `[<project>] <title>`) | 404
 *                                          | 409 (not a group todo)
 *
 * Every task route also answers 401 { status: "unconfigured" } when no key is set, 401
 * { status: "rejected" } when Todoist refuses the key, and 502 { error } for any other failure.
 *
 * Task routes only look the Todoist project up; they never create anything.
 */

export type TodoProviderFactory = (key: string) => TodoProvider;

export interface TodoRouterOptions {
  workspaceRoot: string;
  projectsDir: string;
  providerFactory?: TodoProviderFactory;
  /** The clock "today" and "tomorrow" are read from (server local time). */
  now?: () => Date;
}

/** The `ok` list answer without its status; `sectionUrl` is what "Open section in Todoist" opens. */
type ReadSet = Omit<Extract<TodoListResponse, { status: "ok" }>, "status">;

/** A read set and the id of the Todoist project it was read from. */
interface Loaded {
  projectId: string;
  set: ReadSet;
}

/**
 * The project's todos: open tasks of its read sections classified by todoScope against
 * the live project names (read once per request) — project todos with their prefix
 * stripped, group todos as titled, other projects' tasks dropped — sorted by due date
 * then priority (compareTodos). With `ensureWrite`,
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
  liveProjects: readonly string[],
): Promise<Loaded>;
async function loadReadSet(
  provider: TodoProvider,
  project: string,
  group: string | null,
  ensureWrite: false,
  liveProjects: readonly string[],
): Promise<Loaded | null>;
async function loadReadSet(
  provider: TodoProvider,
  project: string,
  group: string | null,
  ensureWrite: boolean,
  liveProjects: readonly string[],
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
  const tasks: TodoTask[] = [];
  for (const t of raw) {
    const scope = todoScope(t.title, t.section, project, group, liveProjects);
    if (scope === "project") tasks.push({ ...t, title: stripPrefix(t.title, project), scope });
    else if (scope === "group") tasks.push({ ...t, scope });
  }
  tasks.sort(compareTodos);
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
  const now = options.now ?? (() => new Date());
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
      const { set } = await loadReadSet(
        factory(key),
        project,
        found.group,
        true,
        liveProjectNames(projectsDir),
      );
      res.json({ status: "ok", ...set } satisfies TodoListResponse);
    } catch (err) {
      sendFailure(res, err, key, 200);
    }
  });

  /** Runs `action` on a task of the project's read set; 404 for any other task. */
  function taskRoute(
    action: (
      provider: TodoProvider,
      id: string,
      projectId: string,
      res: Response,
      task: TodoTask,
    ) => Promise<void>,
  ) {
    return async (req: { params: Record<string, string> }, res: Response) => {
      const { project, id } = req.params;
      const found = resolveProject(project, res);
      if (!found) return;
      const key = readTodoKey(workspaceRoot);
      if (!key) return void res.status(401).json({ status: "unconfigured" });
      try {
        const provider = factory(key);
        const loaded = await loadReadSet(
          provider,
          project,
          found.group,
          false,
          liveProjectNames(projectsDir),
        );
        const task = loaded?.set.tasks.find((t) => t.id === id);
        if (!loaded || !task) {
          return void res.status(404).json({ error: `Task ${id} is not a todo of ${project}` });
        }
        await action(provider, id, loaded.projectId, res, task);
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

  router.post("/:project/tasks/:id/due", async (req, res) => {
    const body = parseBody(dueBody, req, res);
    if (!body) return;
    const dropRecurrence = body.dropRecurrence ?? false;
    await taskRoute(async (provider, id, _projectId, res, task) => {
      if (body.day === "none" && task.recurring && !dropRecurrence) {
        return void res
          .status(409)
          .json({ error: "Removing the date ends the recurrence; resend with dropRecurrence" });
      }
      await provider.setDue(id, localDay(body.day, now()), { dropRecurrence });
      res.status(204).end();
    })(req, res);
  });

  router.post("/:project/tasks/:id/progress", async (req, res) => {
    const body = parseBody(progressBody, req, res);
    if (!body) return;
    await taskRoute(async (provider, id, _projectId, res) => {
      await provider.setLabel(id, IN_PROGRESS_LABEL, body.on);
      res.status(204).end();
    })(req, res);
  });

  /**
   * Claims of one task run one at a time: the whole check-then-rename, read set included,
   * so a queued claim re-reads Todoist after the first rename and sees the new title (404
   * from a sibling, as the prefix is another live project's; 409 from the same project).
   * The lock covers this panel server only — two panel instances against one Todoist
   * account are not serialised, an accepted limit.
   */
  const claims = createKeyedSerial();

  router.post("/:project/tasks/:id/claim", async (req, res) => {
    const { project, id } = req.params;
    await claims.run(id, () => taskRoute(async (provider, id, _projectId, res, task) => {
      if (task.scope !== "group") {
        return void res.status(409).json({ error: `Task ${id} is not a group todo of ${project}` });
      }
      await provider.renameTask(id, `[${project}] ${task.title.trim()}`);
      res.status(204).end();
    })(req, res));
  });

  return router;
}

/** The local `YYYY-MM-DD` of "today" / "tomorrow" on `now`'s calendar; `none` is null. */
function localDay(day: "today" | "tomorrow" | "none", now: Date): string | null {
  if (day === "none") return null;
  const offset = day === "tomorrow" ? 1 : 0;
  return localISODate(new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset));
}
