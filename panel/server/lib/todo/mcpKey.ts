import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * The Todoist API key, read from the workspace MCP config on every call (no cache):
 * `.mcp.json` (`mcpServers.todoist.env.TODOIST_API_KEY`) first, then
 * `opencode.json` (`mcp.todoist.environment.TODOIST_API_KEY`). Missing files,
 * broken JSON and blank values all yield null. The key is never logged.
 */

function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

function dig(value: unknown, path: string[]): unknown {
  let cur = value;
  for (const key of path) {
    if (cur === null || typeof cur !== "object") return undefined;
    cur = (cur as Record<string, unknown>)[key];
  }
  return cur;
}

function nonBlank(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}

export function readTodoKey(workspaceRoot: string): string | null {
  const fromMcp = nonBlank(
    dig(readJson(join(workspaceRoot, ".mcp.json")), ["mcpServers", "todoist", "env", "TODOIST_API_KEY"]),
  );
  if (fromMcp) return fromMcp;
  return nonBlank(
    dig(readJson(join(workspaceRoot, "opencode.json")), ["mcp", "todoist", "environment", "TODOIST_API_KEY"]),
  );
}
