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

/** Text between two markers of the raw skill, flattened; fails loudly when a marker is missing. */
const between = (from: string, to: string) => {
  const text = raw();
  const start = text.indexOf(from);
  const end = text.indexOf(to, start + from.length);
  expect(start, `marker ${from}`).toBeGreaterThanOrEqual(0);
  expect(end, `marker ${to}`).toBeGreaterThan(start);
  return flat(text.slice(start, end));
};

/** Steps 5 and 6 of the lazy start: the Todoist branch and the fallback change table. */
const branch = () => between("5. **Branch on Todoist:**", "## Classify");
/** The no-Todoist branch of step 5. */
const noTodoist = () => between("**No Todoist MCP tools**", "**Todoist available**");
/** The Todoist-available branch of step 5, up to the fallback step. */
const todoistAvailable = () => between("**Todoist available**", "6. **Fallback: change table**");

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
    expect(branch()).toMatch(/Active changes: <title>[^.]*newest first/);
    expect(text).toMatch(/no active changes[^.]*line is omitted/i);
    // Change listing, frontmatter-only reads and the backfill stay.
    expect(text).toMatch(/\*\*one shell pass\*\*/);
    expect(text).toContain("**only the frontmatter**");
    expect(text).toContain("<project>: backfill change summaries");
  });

  it("lists group todos as rows with `group` first in their Status cell", () => {
    const text = todoistAvailable();
    expect(text).toMatch(/group todos[^.]*per \[\[pavilio-todo\]\][^.]*rows/i);
    expect(text).toMatch(/\*\*Status\*\*[^.]*group todo[^.]*`group` first[^.]*`group, in-progress`/i);
  });

  it("picking a group todo claims it first, then treats it as a picked todo", () => {
    const text = todoistAvailable();
    expect(text).toMatch(/group todo[^.]*claim[^.]*`update-tasks`[^.]*`\[project\] <title>`/i);
    expect(text).toContain("`Claimed for <project>.`");
    expect(text).toMatch(/pick is the consent/i);
    // The claim changes only the title.
    expect(text).toMatch(/only the title changes[^.]*no labels, due date or section/i);
    expect(text).toMatch(/then[^.]*picked todo[^.]*`Todoist task <id>`/i);
  });

  it("the Todo table reads todos by prefix or by sitting unprefixed in the own section", () => {
    expect(todoistAvailable()).toMatch(/by project prefix or by sitting unprefixed in its own section per \[\[pavilio-todo\]\]/i);
  });

  it("picking a # makes the todo the task with its Todoist id attached", () => {
    const text = skill();
    expect(text).toMatch(/title and description become the task[^.]*`Todoist task <id>`/i);
    expect(text).toMatch(/fast-entry step 4/i);
    expect(text).toMatch(/matches an active change's title or names its slug[^.]*continues[^.]*Execute/i);
    expect(text).toMatch(/change(’|'|)s? title or slug[^.]*accepted/i);
  });

  it("backfill and the Title/Age rules are shared by both branches", () => {
    const shared = between("3. Derive **active work**", "4. **Always display");
    expect(shared).toMatch(/\*\*Backfill \(once per change\)\*\* — shared by both branches/);
    expect(shared).toMatch(/\*\*Title and Age\*\* — shared by both branches/);
    expect(shared).toMatch(/\*\*Age\*\* source, in order/);
    const fallback = between("6. **Fallback: change table**", "## Classify");
    expect(fallback).not.toContain("**Backfill (once per change)**");
  });

  it("drops the active-change option when the Active changes line is omitted", () => {
    expect(todoistAvailable()).toMatch(
      /Active changes line is omitted, drop the `an active change` option[^]*Which todo — reply with its `#` — or a different task\?/,
    );
  });

  it("fast-entry close proposal covers a todo picked from the Todo table", () => {
    expect(skill()).toMatch(/`Todoist task <id>` \(a Run from the panel's Todo tab, or a todo picked from the start's Todo table\)/);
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
    expect(branch()).toMatch(/change table[^.]*only[^.]*(fallback|Todoist is missing|no Todoist)/i);
    expect(noTodoist()).toMatch(/fall back to the change table/i);
    expect(noTodoist()).not.toContain("Todo table");
    expect(todoistAvailable()).toContain("**Todo table**");
    expect(todoistAvailable()).toContain("| # | Todo | Due | Status |");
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

describe("session-start todo refresh", () => {
  /** The Todo refresh section, up to the next bold section heading at column 0. */
  const refresh = () => between("\n**Todo refresh** —", "**Once the task is known**");

  it("runs before the table in the Todoist-available branch only", () => {
    expect(todoistAvailable()).toMatch(/run the \*\*Todo refresh\*\*[^.]*then render the \*\*Todo table\*\*/i);
    expect(noTodoist()).not.toMatch(/Todo refresh/);
  });

  it("is gated once per project per day, the gate written before the delta", () => {
    const text = refresh();
    expect(text).toContain("${XDG_STATE_HOME:-$HOME/.local/state}/pavilio/todo-refresh/<p>");
    expect(text).toContain("date +%F");
    expect(text).toMatch(/once per project per day/i);
    expect(text).toMatch(/`mkdir -p` first/);
    expect(text).toMatch(/written before the \*\*Todo delta\*\* is derived/i);
    expect(text).toMatch(/declined or empty refresh is not re-proposed/i);
    expect(text).toMatch(/already holds today[^.]*no window files are read/i);
  });

  it("defines the Refresh window by date prefix in notes (top level) and progress", () => {
    const text = refresh();
    expect(text).toMatch(/\*\*Refresh window\*\*[^.]*previous working day through today/i);
    expect(text).toMatch(/Monday[^.]*Friday[^.]*Sunday/);
    expect(text).toMatch(/`YYYY-MM-DD`[^.]*prefix/);
    expect(text).toMatch(/`projects\/<p>\/notes\/` \(top level only\)/);
    expect(text).toContain("`projects/<p>/progress/`");
    expect(text).toMatch(/progress file this session opened[^.]*does not count/i);
  });

  it("lazy start names the window files as the only extra reads, only when the refresh runs", () => {
    expect(skill()).toMatch(/With no task known yet[^]*Refresh window[^.]*only extra reads[^.]*only when the Todo refresh runs/i);
  });

  it("derives close / add / update only from what the window files state", () => {
    const text = refresh();
    expect(text).toMatch(/\*\*close\*\*[^.]*reports the todo's work as done/i);
    expect(text).toMatch(/\*\*add\*\*[^.]*follow-up or action item for the user[^.]*no matching open todo/i);
    expect(text).toMatch(/project prefix stripped from both sides[^.]*`\[project\]`[^.]*legacy `Project:`/i);
    // The add dedup compares against group todos too.
    expect(text).toMatch(/\*\*add\*\*[^.]*project (todos )?and group todos/i);
    expect(text).toMatch(/\*\*update\*\*[^.]*new due date or (a )?scope change/i);
    expect(text).toMatch(/infer nothing/i);
  });

  it("asks one lettered question and writes nothing before the answer", () => {
    const text = refresh();
    expect(text).toMatch(/numbered list[^.]*kind[^.]*todo[^.]*reason[^.]*file/i);
    expect(text).toMatch(/\[\[pavilio-ask\]\]/);
    expect(text).toContain("- **A)** Apply all *(recommended)*");
    expect(text).toContain("- **B)** Apply only the numbers I give");
    expect(text).toContain("- **C)** Skip");
    expect(text).toContain("- **D)** Other, tell me how");
    // D) is the last option, per pavilio-ask rule 3.
    expect(text.indexOf("**D)**")).toBeGreaterThan(text.indexOf("**C)**"));
    expect(text).toContain("Reply `B 1, 3` to apply only those items");
    expect(text).toMatch(/bare `B`[^.]*ask once which numbers/i);
    expect(text).toMatch(/nothing is written to Todoist before the answer/i);
  });

  it("applies the accepted part through the Todoist MCP per pavilio-todo, then re-reads and renders", () => {
    const text = refresh();
    expect(text).toMatch(/`complete-tasks`/);
    expect(text).toMatch(/`add-tasks`[^.]*\[\[pavilio-todo\]\][^.]*`Pavilio`[^.]*todo section[^.]*`\[project\]` prefix/i);
    expect(text).toMatch(/`update-tasks`[^.]*scope/);
    expect(text).toMatch(/`reschedule-tasks`[^.]*due date/);
    expect(text).toMatch(/re-read the open todos[^.]*render the \*\*Todo table\*\* in (that|the same) reply/i);
    expect(text).toMatch(/no open todos remain[^.]*`No open todos for <project>\.`/i);
  });

  it("asks nothing on an empty delta", () => {
    expect(refresh()).toMatch(/empty \*\*Todo delta\*\*[^.]*no question[^.]*Todo table[^.]*directly/i);
  });

  it("fast-entry runs neither the refresh nor the table", () => {
    const fast = between("**Fast-entry variant**", "## Classify");
    expect(fast).toMatch(/no Todo refresh and no Todo table/i);
  });

  it("rules mention the refresh; the description stays one line", () => {
    const rules = flat(raw().slice(raw().indexOf("## Rules")));
    expect(rules).toMatch(/Todo refresh[^.]*once per project per day/i);
    expect(raw()).toMatch(/^---\nname: pavilio-session-start\ndescription: [^\n]+\n---\n/);
  });
});
