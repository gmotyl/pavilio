import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

/**
 * `skills/pavilio-todo/SKILL.md` is the single todo convention every other skill cites. These
 * tests pin the convention's load-bearing facts and its registration in `AGENTS.md`.
 */

const ROOT = resolve(__dirname, "../../..");
const read = (rel: string) => readFileSync(resolve(ROOT, rel), "utf8");

/**
 * The Todoist install prompt, copied verbatim from the todo-tab design (§ Required-integration
 * notice). The Todo tab (TodoTab) must show exactly the same text; once the client exports it,
 * this constant should be replaced by that export so the two cannot drift.
 */
const TODOIST_INSTALL_PROMPT =
  'Add the Todoist MCP server to this workspace: in .mcp.json add a "todoist" server running ' +
  "`npx -y @doist/todoist-ai` with env TODOIST_API_KEY, and the same server in the mcp block of " +
  "opencode.json. Ask me for the API key (Todoist → Settings → Integrations → Developer) and do not " +
  "print it back. Then tell me to restart the agent and reload the panel.";

/** Collapse line wrapping and blockquote markers so prose wrapped in markdown still matches. */
const flat = (text: string) =>
  text
    .split("\n")
    .map((line) => line.replace(/^\s*>\s?/, "").trim())
    .join(" ")
    .replace(/\s+/g, " ");

describe("pavilio-todo skill", () => {
  const skill = () => read("skills/pavilio-todo/SKILL.md");

  it("pavilio-todo states project, section rule, prefix and create-if-missing", () => {
    const text = flat(skill());
    expect(skill()).toMatch(/^---\nname: pavilio-todo\ndescription: .+\n---/);
    expect(text).toContain("Todoist project `Pavilio`");
    expect(text).toMatch(/`group`[^.]*`PROJECT\.md`[^.]*project name/);
    expect(text).toMatch(/read set[^.]*group section[^.]*project-named section/i);
    expect(text).toContain("`[project]`");
    expect(text).toContain("`Project:`");
    expect(text).toMatch(/create[^.]*project[^.]*section[^.]*missing/i);
    expect(text).toMatch(/Todoist is the only provider/i);
    expect(text).toContain("/pavilio-todo <text>");
    expect(text).toMatch(/argument[^.]*cwd[^.]*conversation/);
    expect(text).toMatch(/no draft confirmation/i);
  });

  it("pavilio-todo carries the install prompt identical to the tab's", () => {
    const text = flat(skill());
    expect(text).toMatch(/Todoist is a required integration/);
    expect(text).toContain(TODOIST_INSTALL_PROMPT);
  });
});

describe("AGENTS.md", () => {
  it("AGENTS.md lists pavilio-todo", () => {
    const agents = read("AGENTS.md");
    const family = agents.slice(agents.indexOf("**pavilio- family**"), agents.indexOf("**Other project skills:**"));
    expect(family).toContain("[`pavilio-todo`](skills/pavilio-todo/SKILL.md)");
  });
});
