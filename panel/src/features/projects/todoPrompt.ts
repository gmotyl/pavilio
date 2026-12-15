/**
 * The prompt the required-integration notice offers to paste into an agent.
 * Kept word for word identical to the one in `skills/pavilio-todo/SKILL.md`.
 */
export const TODOIST_SETUP_PROMPT =
  'Add the Todoist MCP server to this workspace: in .mcp.json add a "todoist" server running ' +
  "`npx -y @doist/todoist-ai` with env TODOIST_API_KEY, and the same server in the mcp block of " +
  "opencode.json. Ask me for the API key (Todoist → Settings → Integrations → Developer) and do not " +
  "print it back. Then tell me to restart the agent and reload the panel.";
