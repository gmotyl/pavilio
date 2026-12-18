import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
// The prompt the Todo tab's required-integration notice shows: the skill must carry the same text.
import { TODOIST_SETUP_PROMPT } from "../../src/features/projects/todoPrompt";

/**
 * `skills/pavilio-todo/SKILL.md` is the single todo convention every other skill cites. These
 * tests pin the convention's load-bearing facts and its registration in `AGENTS.md`.
 */

const ROOT = resolve(__dirname, "../../..");
const read = (rel: string) => readFileSync(resolve(ROOT, rel), "utf8");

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

  it("pavilio-todo defines group todos and claiming them", () => {
    const text = flat(skill());
    expect(text).toContain("**Group todo**");
    // A group todo: group section, no live project's prefix, listed for every project of the group.
    expect(text).toMatch(/\*\*Group todo\*\*[^.]*group section[^.]*no live project's prefix/i);
    expect(text).toMatch(/`\[name\]` or `name:`/);
    expect(text).toMatch(/listed for every project of the group/i);
    // Unprefixed in the project's own section stays the project's todo.
    expect(text).toMatch(/without a prefix in the project's own section belongs to that project/i);
    // The old ambiguous "belongs to the section" wording is gone.
    expect(text).not.toMatch(/belongs to the section, not to a single project/);
    // Claim = rename to `[project] <title>`; the Todo tab offers it as Add to <project>.
    expect(text).toMatch(/\*\*Claim\*\*[^.]*renam[^.]*`\[project\] <title>`[^.]*that project's todo/i);
    expect(text).toContain("`Add to <project>`");
    // Live projects exclude `archived/`; group todos exist only for a real group.
    expect(text).toMatch(/\*\*Group todo\*\*[^.]*live project dir[^.]*`archived\/` excluded/i);
    expect(text).toMatch(/only when the project's `group` differs from its name/i);
    // A group-section todo prefixed with another project belongs to that project.
    expect(text).toMatch(/todo in the group section carrying another project's prefix is that project's/i);
    // The read set assigns unprefixed todos in the project's own section to it as well.
    expect(text).toMatch(/belongs to the project by its project prefix or by sitting unprefixed in its own section/i);
  });

  it("pavilio-todo carries the install prompt identical to the tab's", () => {
    const text = flat(skill());
    expect(text).toMatch(/Todoist is a required integration/);
    expect(text).toContain(TODOIST_SETUP_PROMPT);
  });
});

describe("AGENTS.md", () => {
  it("AGENTS.md lists pavilio-todo", () => {
    const agents = read("AGENTS.md");
    const family = agents.slice(agents.indexOf("**pavilio- family**"), agents.indexOf("**Other project skills:**"));
    expect(family).toContain("[`pavilio-todo`](skills/pavilio-todo/SKILL.md)");
  });
});

describe("skills that write or read todos", () => {
  it("note, note-batch and session-end cite pavilio-todo", () => {
    const note = flat(read("skills/pavilio-note/SKILL.md"));
    const batch = flat(read("skills/pavilio-note-batch/SKILL.md"));
    const end = flat(read("skills/pavilio-session-end/SKILL.md"));
    for (const text of [note, batch, end]) {
      expect(text).toMatch(/per \[\[pavilio-todo\]\][^.]*project[^.]*section[^.]*prefix/);
    }
    // Due dates stay the calling skill's business and are unchanged.
    expect(note).toMatch(/\[\[pavilio-todo\]\][^.]*\.[^.]*for today/);
    expect(batch).toMatch(/\[\[pavilio-todo\]\][^.]*due today/);
    expect(end).toMatch(/Wait for explicit approval before adding any/);
  });

  it("manager has no Todoist mapping table and cites pavilio-todo", () => {
    const raw = read("skills/pavilio-manager/SKILL.md");
    const text = flat(raw);
    expect(raw).not.toContain("## Todoist ↔ project mapping");
    expect(raw).not.toMatch(/\|\s*Workspace project\s*\|\s*Todoist project\s*\|/);
    expect(text).not.toContain("mapped project + prefix");
    expect(text).toMatch(/per \[\[pavilio-todo\]\][^.]*grouped by (project )?prefix/i);
    expect(text).toMatch(/outside `Pavilio`[^.]*unassigned/);
    expect(text).toMatch(/create on confirm[^.]*per \[\[pavilio-todo\]\]/);
  });

  it("manager checks the todo section before creating and sees undated todos as unseen", () => {
    const text = flat(read("skills/pavilio-manager/SKILL.md"));
    // Dedup on confirm: the date-based call never sees undated todos.
    expect(text).toMatch(/before creating[^.]*`find-tasks`[^.]*todo section/i);
    expect(text).toMatch(/skip[^.]*titles? that already exists?/i);
    // Dedup reads the whole read set and compares titles without the project prefix.
    expect(text).toMatch(/`find-tasks`[^.]*Todoist project `Pavilio`[^.]*read set[^.]*project-named section/);
    expect(text).toMatch(/stripping the project prefix[^.]*legacy `Project:`/);
    // The conditional dedup call is part of the fixed budget.
    expect(text).toMatch(/\| Todoist \|[^|]*ONE dedup `find-tasks` call/);
    // Dormancy cannot rest on the date-based call alone.
    expect(text).toMatch(/undated todos[^.]*not seen/i);
    // Unprefixed in a project's own section → that project; group-section → group todo per pavilio-todo.
    expect(text).toMatch(/without a prefix in a project's own section[^.]*that project's/i);
    expect(text).toMatch(/group section[^.]*no live project's prefix[^.]*group todo per \[\[pavilio-todo\]\][^.]*every (group member|project of the group)/i);
    expect(text).toMatch(/unassigned[^.]*section no project reads/i);
  });

  it("manager reads group membership from PROJECT.md frontmatter within its budget", () => {
    const raw = read("skills/pavilio-manager/SKILL.md");
    const budget = raw.slice(raw.indexOf("## Data gathering"), raw.indexOf("## Project todos"));
    // A budget row for group membership: every registry project's `group:` key, frontmatter only,
    // in cross-project mode; the siblings' frontmatter in single-project mode.
    const row = budget.split("\n").find((line) => /^\| Group membership \|/.test(line));
    expect(row).toBeDefined();
    const [, , cross, single] = row!.split("|").map((cell) => cell.trim());
    expect(cross).toMatch(/`PROJECT\.md` frontmatter `group:`/);
    expect(cross).toMatch(/frontmatter only/i);
    expect(single).toMatch(/sibling|other/i);
    expect(single).toMatch(/frontmatter/i);
    // The Project todos rule names that row as the source of group membership.
    const todos = flat(raw.slice(raw.indexOf("## Project todos"), raw.indexOf("## Reconciliation rules")));
    expect(todos).toMatch(/group membership comes from[^.]*`PROJECT\.md` frontmatter `group:`[^.]*budget's Group membership row/i);
  });

  it("pavilio-todo coins no extra glossary term", () => {
    expect(read("skills/pavilio-todo/SKILL.md")).not.toMatch(/provider project/i);
  });

  it("session-start offers to close the originating todo", () => {
    const text = flat(read("skills/pavilio-session-start/SKILL.md"));
    expect(text).toContain("`Todoist task <id>`");
    expect(text).toMatch(/`Todoist task <id>`[^.]*propose closing/);
    expect(text).toMatch(/close it only (on|after) the user's yes/i);
  });
});
