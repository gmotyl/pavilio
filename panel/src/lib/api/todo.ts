import type { DueBody, ProgressBody, TodoCommentsResponse, TodoListResponse } from "../../../shared/api/todo";
import { apiGet, apiPost } from "./client";

/**
 * Typed client for the `/api/todo` route family. Task actions answer 204, so they resolve to
 * `void`; a refusal rejects with an `ApiError` carrying the status (404 outside the project's
 * read set, 401 for a rejected key, 409 for a refused due change or a claim of a project todo).
 */

const BASE = "/api/todo";

const projectUrl = (project: string) => `${BASE}/${encodeURIComponent(project)}`;
const taskUrl = (project: string, id: string) => `${projectUrl(project)}/tasks/${encodeURIComponent(id)}`;

export const todoApi = {
  list: (project: string) => apiGet<TodoListResponse>(projectUrl(project)),
  close: (project: string, id: string) => apiPost<void>(`${taskUrl(project, id)}/close`),
  comments: (project: string, id: string) => apiGet<TodoCommentsResponse>(`${taskUrl(project, id)}/comments`),
  /** Moves the todo to a day, or removes its date with `day: "none"`. */
  due: (project: string, id: string, body: DueBody) => apiPost<void>(`${taskUrl(project, id)}/due`, body),
  /** Adds or removes the todo's `in-progress` label. */
  progress: (project: string, id: string, body: ProgressBody) =>
    apiPost<void>(`${taskUrl(project, id)}/progress`, body),
  /** Claims a group todo for the project: Todoist's title gains the `[<project>]` prefix. */
  claim: (project: string, id: string) => apiPost<void>(`${taskUrl(project, id)}/claim`),
};
