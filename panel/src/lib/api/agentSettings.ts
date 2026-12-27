import type {
  AgentConfig,
  RunActionBody,
  RunActionResponse,
  SettingsFileContent,
  WorkspaceAction,
  WriteSettingsBody,
} from "../../../shared/api/agent-settings";
import { apiGet, apiPost, apiSend } from "./client";

/** Typed client for the `/api/agent-settings` route family. */

const BASE = "/api/agent-settings";

export const agentSettingsApi = {
  /** The agents with configuration files on this machine. */
  list: () => apiGet<AgentConfig[]>(BASE),
  read: (path: string) => apiGet<SettingsFileContent>(`${BASE}/read?path=${encodeURIComponent(path)}`),
  /** Replaces an existing file's content. Resolves on any 2xx without reading the body. */
  write: (path: string, content: string) =>
    apiSend(`${BASE}/write`, { path, content } satisfies WriteSettingsBody),
  /** The Workspace Actions this workspace can run. */
  actions: () => apiGet<WorkspaceAction[]>(`${BASE}/actions`),
  /** An action that timed out or overran its output rejects; the `ApiError` body holds the output. */
  runAction: (action: string) =>
    apiPost<RunActionResponse>(`${BASE}/run-action`, { action } satisfies RunActionBody),
};
