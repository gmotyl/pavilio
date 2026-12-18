import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

/**
 * `skills/pavilio-session-start/SKILL.md` — a start without a task offers the project's Todoist
 * todos as the todo table; the change table survives only as the no-Todoist fallback.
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

const raw = () => read("skills/pavilio-session-start/SKILL.md");
const skill = () => flat(raw());

describe("session-start todo table", () => {
  it("renders the todo table with its four columns, read per pavilio-todo", () => {
    const text = skill();
    expect(text).toContain("**Todo table**");
    expect(raw()).toContain("| # | Todo | Due | Status |");
    expect(text).toMatch(/Todo table[^.]*read set[^.]*project prefix[^.]*per \[\[pavilio-todo\]\]/i);
    expect(text).toMatch(/top-level todos only/i);
  });

  it("sorts dated todos by due ascending, then undated, ties by priority", () => {
    const text = skill();
    expect(text).toMatch(/due date ascending[^.]*overdue first[^.]*then undated/i);
    expect(text).toMatch(/ties[^.]*priority[^.]*p1 first/i);
  });

  it("links the prefix-stripped title and formats Due and Status", () => {
    const text = skill();
    expect(text).toContain("https://app.todoist.com/app/task/<id>");
    expect(text).toMatch(/\*\*Todo\*\*[^.]*title without (its|the) project prefix[^.]*linked/i);
    expect(text).toMatch(/\*\*Due\*\*[^.]*`YYYY-MM-DD`[^.]*`—`/);
    expect(text).toMatch(/\*\*Status\*\*[^.]*labels[^.]*comma-joined[^.]*`—`/);
  });

  it("shows active changes as one line under the table, newest first", () => {
    const text = skill();
    expect(text).toContain("`Active changes: <title> (<age>) · …`");
    expect(text).toMatch(/Active changes:[^.]*newest first/);
    expect(text).toMatch(/no active changes[^.]*line is omitted/i);
    // Change listing, frontmatter-only reads and the backfill stay.
    expect(text).toMatch(/\*\*one shell pass\*\*/);
    expect(text).toContain("**only the frontmatter**");
    expect(text).toContain("<project>: backfill change summaries");
  });

  it("picking a # makes the todo the task with its Todoist id attached", () => {
    const text = skill();
    expect(text).toMatch(/title and description become the task[^.]*`Todoist task <id>`/i);
    expect(text).toMatch(/fast-entry step 4/i);
    expect(text).toMatch(/matches an active change's title or names its slug[^.]*continues[^.]*Execute/i);
    expect(text).toMatch(/change(’|'|)s? title or slug[^.]*accepted/i);
  });

  it("says so when no todos are open", () => {
    const text = skill();
    expect(text).toContain("`No open todos for <project>.`");
    expect(text).toMatch(/No open todos for <project>\.`[^"]*Active changes line[^"]*"What do you want to work on today\?"/);
  });

  it("falls back to the change table when Todoist is missing", () => {
    const text = skill();
    expect(text).toMatch(/No Todoist MCP tools[^.]*required-integration notice[^.]*\[\[pavilio-todo\]\]/i);
    expect(raw()).toContain("| # | Title | Description | Age |");
    expect(text).toMatch(/change table[^.]*only[^.]*(fallback|Todoist is missing|no Todoist)/i);
    expect(text).toContain("Continue this change, or do you have a different task?");
    expect(text).toContain("Which change — reply with its `#` — or a different task?");
  });

  it("frontmatter description mentions the todo table", () => {
    const description = raw().match(/^---\nname: pavilio-session-start\ndescription: (.+)\n---/)?.[1] ?? "";
    expect(description).toMatch(/todo table/i);
    expect(description).toMatch(/Todoist/);
    expect(description).toContain('THE skill for the word "resume"');
  });

  it("lazy start allows the Todoist read", () => {
    expect(skill()).toMatch(/With no task known yet[^.]*Todoist/i);
  });

  it("rules describe the todo table and the fallback change table", () => {
    const rules = flat(raw().slice(raw().indexOf("## Rules")));
    expect(rules).toMatch(/todo table/i);
    expect(rules).toMatch(/Active changes:/);
    expect(rules).toMatch(/change table[^.]*Todoist/i);
    expect(rules).not.toMatch(/Active changes are always shown as the change table/);
  });
});
