import type { MarkPutResponse } from "../../../shared/api/projects/mark";
import type { MockupImportResponse, MockupInspectResponse, MockupTodayResponse } from "../../../shared/api/projects/mockups";
import type {
  ContextResponse,
  CreateProjectRequest,
  CreateProjectResponse,
  DefaultTerminalUserRequest,
  DefaultTerminalUserResponse,
  DefaultTerminalUsersResponse,
  FileReadResponse,
  PlansTreeResponse,
  ProjectDetailResponse,
  ProjectsListResponse,
  RenameGroupRequest,
  RenameGroupResponse,
  SetGroupRequest,
  SetGroupResponse,
  WikiResponse,
} from "../../../shared/api/projects/projects";
import type { QaDeleteResponse } from "../../../shared/api/projects/qa";
import type { RunScriptResponse } from "../../../shared/api/projects/scripts";
import { apiGet, apiPost } from "./client";

/**
 * Typed client for the `/api/projects/…` route family (every router mounted
 * under it: projects, mockups, mark, qa, scripts). Each function sends exactly
 * the request its call sites built by hand: same encoding, same method and
 * body, and no `fetch` init unless the call site passed one.
 */

const BASE = "/api/projects";

/** `/api/projects/<name>`, the name encoded as one path segment. */
const project = (name: string) => `${BASE}/${encodeURIComponent(name)}`;
const markUrl = (name: string) => `${project(name)}/mark`;

export const projectsApi = {
  list: () => apiGet<ProjectsListResponse>(BASE),
  /** A live or archived project; 404 (as `ApiError`) when there is neither. */
  detail: (name: string) => apiGet<ProjectDetailResponse>(project(name)),
  /** 201 with the new name; 409 `ApiError` whose body is a `CreateProjectConflict`. */
  create: (body: CreateProjectRequest) => apiPost<CreateProjectResponse>(BASE, body),

  wiki: (name: string) => apiGet<WikiResponse>(`${project(name)}/wiki`),
  context: (name: string) => apiGet<ContextResponse>(`${project(name)}/context`),
  contextFile: (name: string, absolutePath: string, init?: { signal?: AbortSignal }) =>
    apiGet<FileReadResponse>(`${project(name)}/context/read?path=${encodeURIComponent(absolutePath)}`, init),
  plansTree: (name: string) => apiGet<PlansTreeResponse>(`${project(name)}/plans-tree`),
  planFile: (name: string, absolutePath: string, init?: { signal?: AbortSignal }) =>
    apiGet<FileReadResponse>(`${project(name)}/plans/read?path=${encodeURIComponent(absolutePath)}`, init),

  runScript: (name: string, scriptId: string) =>
    apiPost<RunScriptResponse>(`${project(name)}/scripts/${encodeURIComponent(scriptId)}/run`),

  setGroup: (name: string, body: SetGroupRequest) =>
    apiPost<SetGroupResponse>(`${project(name)}/group`, body, { method: "PUT" }),
  renameGroup: (body: RenameGroupRequest) => apiPost<RenameGroupResponse>(`${BASE}/groups/rename`, body),

  defaultTerminalUsers: () => apiGet<DefaultTerminalUsersResponse>(`${BASE}/default-terminal-users`),
  setDefaultTerminalUser: (name: string, body: DefaultTerminalUserRequest) =>
    apiPost<DefaultTerminalUserResponse>(`${project(name)}/default-terminal-user`, body, { method: "PUT" }),

  /** The server's local date. Always sends an init, as its call site did. */
  mockupsToday: (name: string, { signal }: { signal?: AbortSignal } = {}) =>
    apiGet<MockupTodayResponse>(`${project(name)}/mockups/today`, { signal }),
  /** Multipart: `files`. */
  inspectMockups: (name: string, body: FormData, { signal }: { signal?: AbortSignal } = {}) =>
    apiPost<MockupInspectResponse>(`${project(name)}/mockups/inspect`, body, { signal }),
  /** Multipart: `files`, plus one `slugs` field per file. */
  importMockups: (name: string, body: FormData) => apiPost<MockupImportResponse>(`${project(name)}/mockups/import`, body),

  /** Delete `path` (relative to `qa/`, `/`-separated); each segment is encoded on its own. */
  deleteQa: (name: string, path: string) =>
    apiPost<QaDeleteResponse>(`${project(name)}/qa/${path.split("/").map(encodeURIComponent).join("/")}`, undefined, {
      method: "DELETE",
    }),

  /** The mark image's URL: the `<img>` source (GET) and the PUT/DELETE target. */
  markUrl,
  /** Multipart: `image`. */
  uploadMark: (name: string, body: FormData) => apiPost<MarkPutResponse>(markUrl(name), body, { method: "PUT" }),
  deleteMark: (name: string) => apiPost<void>(markUrl(name), undefined, { method: "DELETE" }),
};
