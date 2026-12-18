import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { __resetSessionStoreForTests } from "../../terminal/sessionStore";
import { cleanup, fireEvent, render as renderUi, screen, waitFor, within } from "@testing-library/react";
import type { ReactElement } from "react";
import { queryWrapper } from "../../../test-support/queryWrapper";
import { MemoryRouter } from "react-router-dom";
import { todoistAddUrl } from "../todoistLinks";
import { TodoTab } from "../TodoTab";
import { TODOIST_SETUP_PROMPT } from "../todoPrompt";
import { useTodoCount, type TodoListResponse, type TodoTask } from "../useTodoList";
import { useProjectTabs } from "../useProjectTabs";
import { ProjectTabsBar } from "../ProjectTabs";

vi.mock("../../../lib/clipboard", () => ({
  copyToClipboard: vi.fn(async () => true),
}));
import { copyToClipboard } from "../../../lib/clipboard";

/** Every render gets a fresh query cache, as the panel's one cache would hold. */
const render = (ui: ReactElement) => renderUi(ui, { wrapper: queryWrapper().wrapper });

const PROJECT = "pavilio";
// Due dates in the current year show without one; fixtures follow the clock so this stays true.
const YEAR = new Date().getFullYear();

function task(over: Partial<TodoTask> & { id: string }): TodoTask {
  return {
    title: `Task ${over.id}`,
    description: "",
    recurring: false,
    priority: 4,
    commentCount: 0,
    section: "workspace",
    labels: [],
    url: `https://app.todoist.com/app/task/${over.id}`,
    scope: "project",
    ...over,
  };
}

const ROTATE = task({
  id: "t1",
  title: "Rotate the Todoist key committed in .mcp.json",
  description: "Check whether .mcp.json reaches the public repo.\nSecond line stays hidden.",
  due: { date: `${YEAR}-12-14`, isOverdue: true, isToday: false },
  priority: 1,
  commentCount: 2,
  section: "workspace",
});
const ARCHIVE = task({
  id: "t2",
  title: "Archive pareto-06 change",
  description: "PRs #10 and #11 merged.",
  due: { date: `${YEAR}-12-15`, isOverdue: false, isToday: true },
  priority: 2,
});
const SPIKE = task({ id: "t3", title: "Web push spike on Android Chrome", priority: 3, section: "pavilio" });
const LATER = task({
  id: "t4",
  title: "Later thing",
  due: { date: `${YEAR}-12-24`, isOverdue: false, isToday: false },
  priority: 4,
  section: "pavilio",
});

function ok(tasks: TodoTask[], extra: Partial<Extract<TodoListResponse, { status: "ok" }>> = {}): TodoListResponse {
  return {
    status: "ok",
    writeSection: "workspace",
    sectionUrl: "https://app.todoist.com/app/project/p1",
    sections: ["workspace", "pavilio"],
    tasks,
    ...extra,
  };
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

/** Answers for `GET /api/todo/pavilio`, one per call; the last one repeats. */
let answers: Array<() => Response | Promise<Response>>;
let fetchMock: ReturnType<typeof vi.fn>;
/** The list GETs so far; the tab also reads the shared session list for Run and Ask. */
const listGets = () => fetchMock.mock.calls.filter(([url]) => String(url) === `/api/todo/${PROJECT}`).length;

beforeEach(() => {
  answers = [];
  fetchMock = vi.fn(async (input: string) => {
    const url = String(input);
    if (url !== `/api/todo/${PROJECT}`) return json({ error: "unexpected" }, 404);
    const next = answers.length > 1 ? answers.shift()! : answers[0]!;
    return next();
  });
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  __resetSessionStoreForTests();
  vi.mocked(copyToClipboard).mockClear();
});

function renderTab() {
  // Run navigates through the router (useLaunchRun), as in ProjectView.
  return render(
    <MemoryRouter>
      <TodoTab projectName={PROJECT} />
    </MemoryRouter>,
  );
}

/** The tab bar as ProjectView wires it: the count comes from the list response. */
function TabsWithTodo() {
  const todoCount = useTodoCount(PROJECT);
  const { tabs } = useProjectTabs({ projectName: PROJECT, section: "todo", hasRepos: false, todoCount });
  return <ProjectTabsBar tabs={tabs} onToggleSearch={() => {}} />;
}

const rows = () => screen.getAllByTestId("todo-row");

describe("TodoTab", () => {
  it("shows the task count on the tab", async () => {
    answers = [() => json(ok([ROTATE, ARCHIVE, SPIKE]))];
    render(
      <MemoryRouter>
        <TabsWithTodo />
        <TodoTab projectName={PROJECT} />
      </MemoryRouter>,
    );
    await screen.findAllByTestId("todo-row");
    const link = screen.getByTestId("project-tabs-bar").querySelector(`a[href="/project/${PROJECT}/todo"]`)!;
    await waitFor(() => expect(within(link as HTMLElement).getByTestId("tab-count").textContent).toBe("3"));
    expect(link.textContent).toBe("Todo3");
  });

  it("header has the view switch and no section pills", async () => {
    answers = [() => json(ok([ROTATE]))];
    renderTab();
    await screen.findAllByTestId("todo-row");
    const header = screen.getByTestId("todo-header");
    expect(within(header).getByTestId("todo-source").textContent).toBe("Todoist · Pavilio");
    // The sections the list reads are no longer shown as pills.
    expect(within(header).queryAllByTestId("todo-chip")).toHaveLength(0);
    expect(header.textContent).not.toContain("workspace");

    const view = within(header).getByRole("group", { name: "View" });
    const options = within(view).getAllByRole("button");
    expect(options.map((b) => b.textContent)).toEqual(["List", "Columns"]);
    // Nothing stored: List.
    expect(options.map((b) => b.getAttribute("aria-pressed"))).toEqual(["true", "false"]);

    const refresh = within(header).getByRole("button", { name: "Refresh" });
    expect(refresh.textContent).toBe("↻ Refresh");
    // Source, view switch, refresh, then add: the Todoist app's add view, prefilled.
    const add = within(header).getByRole("link", { name: "Add todo in Todoist" });
    expect(add.textContent).toBe("+");
    expect(add.getAttribute("href")).toBe(todoistAddUrl(PROJECT, "workspace"));
    expect(refresh.nextElementSibling).toBe(add);
    expect(header.lastElementChild).toBe(add);

    answers = [() => json(ok([ROTATE, SPIKE]))];
    fireEvent.click(refresh);
    await waitFor(() => expect(rows()).toHaveLength(2));
    expect(listGets()).toBe(2);
  });

  it("renders priority dot, stripped title, markdown description and due label", async () => {
    answers = [() => json(ok([ROTATE, ARCHIVE, SPIKE, LATER]))];
    renderTab();
    await screen.findAllByTestId("todo-row");
    const [r1, r2, r3, r4] = rows();

    // Priority dot: p1 red, p2 amber, p3 blue, p4 grey.
    const dot = (r: HTMLElement) => within(r).getByTestId("todo-prio");
    expect(dot(r1!).style.borderColor).toBe("var(--red)");
    expect(dot(r2!).style.borderColor).toBe("var(--accent)");
    expect(dot(r3!).style.borderColor).toBe("var(--blue)");
    expect(dot(r4!).style.borderColor).toBe("var(--text-tertiary)");
    expect(dot(r1!).getAttribute("title")).toBe("Priority 1");

    // Title as the server sent it (prefix already stripped).
    expect(within(r1!).getByTestId("todo-title").textContent).toBe(ROTATE.title);

    // Description: the whole text as markdown; none at all when the todo has none.
    const desc = within(r1!).getByTestId("todo-desc");
    expect(desc.textContent).toBe("Check whether .mcp.json reaches the public repo.\nSecond line stays hidden.");
    expect(within(r3!).queryByTestId("todo-desc")).toBeNull();

    // Due: overdue red, today green, otherwise the date, or "No date".
    const due = (r: HTMLElement) => within(r).getByTestId("todo-due");
    expect(due(r1!).style.color).toBe("var(--red)");
    expect(due(r1!).textContent).toBe("Dec 14");
    expect(due(r2!).style.color).toBe("var(--green)");
    expect(due(r2!).textContent).toBe("Today");
    expect(due(r3!).textContent).toBe("No date");
    expect(due(r4!).textContent).toBe("Dec 24");
    expect(due(r4!).style.color).toBe("");

    // The source section is not on the card (mockup).
    expect(within(r1!).queryByTestId("todo-section")).toBeNull();
  });

  it("orders actions Run, Ask, Close, Open", async () => {
    answers = [() => json(ok([ROTATE]))];
    renderTab();
    const [row] = await screen.findAllByTestId("todo-row");
    const actions = within(row!).getByTestId("todo-actions");
    expect([...actions.children].map((b) => b.textContent)).toEqual(["▶ Run▾", "? Ask · EN▾", "✕", "↗ Open"]);
    // The actions wrap onto more lines in a narrow pane.
    expect(actions.className).toContain("flex-wrap");
  });

  it("keeps response order", async () => {
    // Deliberately not sorted by priority, due date or title.
    answers = [() => json(ok([SPIKE, ROTATE, LATER, ARCHIVE]))];
    renderTab();
    await screen.findAllByTestId("todo-row");
    expect(rows().map((r) => within(r).getByTestId("todo-title").textContent)).toEqual([
      SPIKE.title,
      ROTATE.title,
      LATER.title,
      ARCHIVE.title,
    ]);
  });

  it("shows the empty state with section and prefix hint", async () => {
    answers = [() => json(ok([]))];
    renderTab();
    const empty = await screen.findByTestId("todo-empty");
    expect(empty.textContent).toContain("No todos for pavilio");
    expect(within(empty).getByTestId("todo-empty-section").textContent).toBe("workspace");
    expect(within(empty).getByTestId("todo-empty-prefix").textContent).toBe("[pavilio]");
    const link = within(empty).getByRole("link", { name: "Open section in Todoist ↗" });
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("href")).toBe("https://app.todoist.com/app/project/p1");
    expect(link.getAttribute("rel")).toBe("noopener");
    expect(screen.queryAllByTestId("todo-row")).toHaveLength(0);
    // The header still names the source.
    expect(screen.getByTestId("todo-header")).toBeTruthy();
  });

  it("shows the required-integration notice with a copyable prompt", async () => {
    answers = [() => json({ status: "unconfigured" })];
    renderTab();
    const notice = await screen.findByTestId("todo-notice");
    expect(within(notice).getByRole("heading").textContent).toBe("Todoist is a required integration");
    expect(notice.textContent).toContain("read and write your todos through the Todoist MCP server");
    expect(notice.textContent).not.toContain("The key was rejected");
    expect(within(notice).getByTestId("todo-setup-prompt").textContent).toBe(TODOIST_SETUP_PROMPT);
    expect(TODOIST_SETUP_PROMPT).toBe(
      'Add the Todoist MCP server to this workspace: in .mcp.json add a "todoist" server running ' +
        "`npx -y @doist/todoist-ai` with env TODOIST_API_KEY, and the same server in the mcp block of " +
        "opencode.json. Ask me for the API key (Todoist → Settings → Integrations → Developer) and do not " +
        "print it back. Then tell me to restart the agent and reload the panel.",
    );
    fireEvent.click(within(notice).getByRole("button", { name: "Copy prompt" }));
    expect(copyToClipboard).toHaveBeenCalledWith(TODOIST_SETUP_PROMPT);
    await waitFor(() => expect(within(notice).getByRole("button", { name: "Copied" })).toBeTruthy());
    // No list, no rows.
    expect(screen.queryAllByTestId("todo-row")).toHaveLength(0);
  });

  it("shows the rejected-key line", async () => {
    answers = [() => json({ status: "rejected" })];
    renderTab();
    const notice = await screen.findByTestId("todo-notice");
    const first = notice.firstElementChild!;
    expect(first.textContent).toBe("The key was rejected");
    expect(within(notice).getByRole("heading").textContent).toBe("Todoist is a required integration");
    expect(within(notice).getByTestId("todo-setup-prompt").textContent).toBe(TODOIST_SETUP_PROMPT);
  });

  it("shows the year on a due date outside the current year", async () => {
    const NEXT = task({ id: "n1", due: { date: `${YEAR + 1}-01-03`, isOverdue: false, isToday: false } });
    const PAST = task({ id: "p1", due: { date: `${YEAR - 1}-11-30`, isOverdue: true, isToday: false } });
    answers = [() => json(ok([NEXT, PAST, LATER]))];
    renderTab();
    await screen.findAllByTestId("todo-row");
    const [r1, r2, r3] = rows();
    expect(within(r1!).getByTestId("todo-due").textContent).toBe(`Jan 3, ${YEAR + 1}`);
    expect(within(r2!).getByTestId("todo-due").textContent).toBe(`Nov 30, ${YEAR - 1}`);
    expect(within(r3!).getByTestId("todo-due").textContent).toBe("Dec 24");
  });

  it("shows the due time after the date when the due has one", async () => {
    const TODAY_AT = task({
      id: "a1",
      due: { date: `${YEAR}-12-15T14:00:00`, time: "14:00", isOverdue: false, isToday: true },
    });
    const LATER_AT = task({
      id: "a2",
      due: { date: `${YEAR}-12-24T09:30:00`, time: "09:30", isOverdue: false, isToday: false },
    });
    const OVERDUE_AT = task({
      id: "a3",
      due: { date: `${YEAR}-12-14T08:05:00`, time: "08:05", isOverdue: true, isToday: false },
    });
    answers = [() => json(ok([TODAY_AT, LATER_AT, OVERDUE_AT, LATER]))];
    renderTab();
    await screen.findAllByTestId("todo-row");
    const due = rows().map((r) => within(r).getByTestId("todo-due"));
    expect(due.map((d) => d.textContent)).toEqual(["Today 14:00", "Dec 24 09:30", "Dec 14 08:05", "Dec 24"]);
    expect(due[0]!.style.color).toBe("var(--green)");
    expect(due[2]!.style.color).toBe("var(--red)");
  });

  it("renders the task's labels as chips, none when it has none", async () => {
    const LABELLED = task({ id: "l1", labels: [{ name: "important", color: "#e05194" }, { name: "next" }] });
    answers = [() => json(ok([LABELLED, LATER]))];
    renderTab();
    await screen.findAllByTestId("todo-row");
    const [r1, r2] = rows();
    expect(within(r1!).getAllByTestId("todo-label").map((l) => l.textContent)).toEqual(["◆important", "◆next"]);
    expect(within(r2!).queryAllByTestId("todo-label")).toHaveLength(0);
    // A coloured label carries its Todoist colour (glyph and name); an uncoloured one stays neutral.
    const [coloured, neutral] = within(r1!).getAllByTestId("todo-label");
    expect(coloured!.style.color).toBe("rgb(224, 81, 148)");
    expect(within(coloured!).getByTestId("todo-label-glyph").textContent).toBe("◆");
    expect(neutral!.style.color).toBe("");
    expect(within(neutral!).getByTestId("todo-label-glyph").textContent).toBe("◆");
  });

  it("explains a rejected key differently from a missing one", async () => {
    answers = [() => json({ status: "unconfigured" })];
    const first = renderTab();
    const unconfigured = (await screen.findByTestId("todo-notice")).textContent;
    first.unmount();

    answers = [() => json({ status: "rejected" })];
    renderTab();
    const rejected = (await screen.findByTestId("todo-notice")).textContent;
    expect(unconfigured).toContain("No Todoist MCP with an API key is configured in this workspace.");
    expect(rejected).toContain("Todoist refused the API key configured in this workspace.");
    expect(rejected).not.toContain("No Todoist MCP with an API key is configured");
    expect(unconfigured).not.toContain("Todoist refused the API key");
  });

  it("refetches from the notice's refresh", async () => {
    answers = [() => json({ status: "unconfigured" }), () => json(ok([ROTATE]))];
    renderTab();
    const notice = await screen.findByTestId("todo-notice");
    const refresh = within(notice).getByRole("button", { name: "Refresh" });
    expect(refresh.textContent).toBe("↻ Refresh");
    fireEvent.click(refresh);
    // A key added later loads the list without a panel restart.
    await waitFor(() => expect(rows()).toHaveLength(1));
    expect(listGets()).toBe(2);
    expect(screen.queryByTestId("todo-notice")).toBeNull();
  });

  it("keeps rows and shows retry when a refresh fails", async () => {
    answers = [() => json(ok([ROTATE, ARCHIVE])), () => json({ error: "upstream down" }, 502)];
    renderTab();
    await screen.findAllByTestId("todo-row");
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    const error = await screen.findByTestId("todo-error");
    expect(error.textContent).toContain("upstream down");
    expect(rows()).toHaveLength(2);

    answers = [() => Promise.reject(new TypeError("Failed to fetch"))];
    fireEvent.click(within(error).getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(screen.getByTestId("todo-error").textContent).toContain("Failed to fetch"));
    expect(rows()).toHaveLength(2);

    answers = [() => json(ok([ROTATE, ARCHIVE, SPIKE]))];
    fireEvent.click(within(screen.getByTestId("todo-error")).getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(rows()).toHaveLength(3));
    expect(screen.queryByTestId("todo-error")).toBeNull();
  });

  it("shows the ensure warning in the header", async () => {
    answers = [() => json(ok([ROTATE], { warning: "Could not create section workspace" }))];
    renderTab();
    await screen.findAllByTestId("todo-row");
    const header = screen.getByTestId("todo-header");
    expect(within(header).getByTestId("todo-warning").textContent).toContain("Could not create section workspace");
  });
});
