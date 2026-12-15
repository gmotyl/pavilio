import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import type { TerminalLauncher } from "../../../preferences/declarations";
import { resolveRunLoop } from "../../agents/launcherRunLoop";
import { TodoTab } from "../TodoTab";
import { taskRunLine, todoRunObjective } from "../runPrompt";
import { BLOCKED_TEXT, type ProjectLauncher } from "../useProjectLauncher";
import { useTodoCount, type TodoListResponse, type TodoTask } from "../useTodo";
import { useProjectTabs } from "../useProjectTabs";
import { ProjectTabsBar } from "../ProjectTabs";

const launch = vi.fn(async (_line: string) => {});
const launchProjects: string[] = [];
vi.mock("../useLaunchRun", () => ({
  useLaunchRun: (project: string) => {
    launchProjects.push(project);
    return launch;
  },
}));

let projectLauncher: ProjectLauncher;
vi.mock("../useProjectLauncher", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../useProjectLauncher")>()),
  useProjectLauncher: () => projectLauncher,
}));

const PROJECT = "pavilio";

const READY: TerminalLauncher = { name: "mine", command: "tool", runLoop: "/goal {prompt}", promptFlag: "" };
const WHOLE_LINE: TerminalLauncher = { name: "mine", command: "claude", runLoop: 'claude "/goal {prompt}"' };

function pick(launcher: TerminalLauncher): ProjectLauncher {
  return { launcher, state: resolveRunLoop(launcher), offered: [launcher], overridden: false, setLauncher: () => {} };
}

function task(over: Partial<TodoTask> & { id: string }): TodoTask {
  return {
    title: `Task ${over.id}`,
    description: "",
    priority: 4,
    commentCount: 0,
    section: "workspace",
    url: `https://app.todoist.com/app/task/${over.id}`,
    ...over,
  };
}

const ROTATE = task({
  id: "t1",
  title: "Rotate the Todoist key",
  description: "Check the public repo.\nSecond line.",
  commentCount: 2,
});
const ARCHIVE = task({ id: "t2", title: "Archive pareto-06" });
const SPIKE = task({ id: "t3", title: "Web push spike" });

function ok(tasks: TodoTask[]): TodoListResponse {
  return {
    status: "ok",
    writeSection: "workspace",
    sectionUrl: "https://app.todoist.com/app/project/p1",
    sections: ["workspace"],
    tasks,
  };
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

type Handler = (init?: RequestInit) => Response | Promise<Response>;
let routes: Record<string, Handler>;
let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  projectLauncher = pick(READY);
  routes = { [`GET /api/todo/${PROJECT}`]: () => json(ok([ROTATE, ARCHIVE, SPIKE])) };
  fetchMock = vi.fn(async (input: string, init?: RequestInit) => {
    const key = `${init?.method ?? "GET"} ${String(input)}`;
    const handler = routes[key];
    return handler ? handler(init) : json({ error: `unexpected ${key}` }, 404);
  });
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal("alert", vi.fn());
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  launch.mockClear();
  launchProjects.length = 0;
});

const titles = () => screen.getAllByTestId("todo-row").map((r) => within(r).getByTestId("todo-title").textContent);
const row = (title: string) =>
  screen.getAllByTestId("todo-row").find((r) => within(r).getByTestId("todo-title").textContent === title)!;
const calls = (key: string) =>
  fetchMock.mock.calls.filter(([url, init]) => `${(init as RequestInit | undefined)?.method ?? "GET"} ${url}` === key);

describe("TodoTab actions", () => {
  it("Run launches the objective with the project's launcher", async () => {
    render(<TodoTab projectName={PROJECT} />);
    await screen.findAllByTestId("todo-row");
    const run = within(row(ROTATE.title)).getByTestId("todo-run") as HTMLButtonElement;
    expect(run.disabled).toBe(false);
    fireEvent.click(run);
    await waitFor(() => expect(launch).toHaveBeenCalledTimes(1));
    expect(launch).toHaveBeenCalledWith(taskRunLine(READY, todoRunObjective(PROJECT, ROTATE)));
    expect(launchProjects.every((p) => p === PROJECT)).toBe(true);
  });

  it("Run starts one launch at a time: every Run is disabled while one is pending", async () => {
    let settle!: () => void;
    launch.mockImplementationOnce(() => new Promise<void>((r) => (settle = r)));
    render(<TodoTab projectName={PROJECT} />);
    await screen.findAllByTestId("todo-row");
    const runOf = (title: string) => within(row(title)).getByTestId("todo-run") as HTMLButtonElement;

    fireEvent.click(runOf(ROTATE.title));
    fireEvent.click(runOf(ROTATE.title));
    fireEvent.click(runOf(SPIKE.title));
    expect(launch).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(runOf(ROTATE.title).disabled).toBe(true));
    expect(runOf(SPIKE.title).disabled).toBe(true);

    settle();
    await waitFor(() => expect(runOf(ROTATE.title).disabled).toBe(false));
    expect(runOf(SPIKE.title).disabled).toBe(false);
    fireEvent.click(runOf(SPIKE.title));
    await waitFor(() => expect(launch).toHaveBeenCalledTimes(2));
  });

  it("Run is disabled when the launcher is not ready", async () => {
    projectLauncher = pick(WHOLE_LINE);
    render(<TodoTab projectName={PROJECT} />);
    await screen.findAllByTestId("todo-row");
    const run = within(row(ROTATE.title)).getByTestId("todo-run") as HTMLButtonElement;
    expect(run.disabled).toBe(true);
    expect(run.getAttribute("title")).toBe(BLOCKED_TEXT);
    fireEvent.click(run);
    expect(launch).not.toHaveBeenCalled();
  });

  it("Close removes the row and restores it on failure", async () => {
    let settle!: (r: Response) => void;
    routes[`POST /api/todo/${PROJECT}/tasks/t2/close`] = () => new Promise<Response>((r) => (settle = r));
    render(<TodoTab projectName={PROJECT} />);
    await screen.findAllByTestId("todo-row");

    fireEvent.click(within(row(ARCHIVE.title)).getByTestId("todo-close"));
    // Gone at once, before the server answers.
    expect(titles()).toEqual([ROTATE.title, SPIKE.title]);
    await waitFor(() => expect(calls(`POST /api/todo/${PROJECT}/tasks/t2/close`)).toHaveLength(1));

    settle(json({ error: "Todoist is down" }, 502));
    // Back in its place, with the reason.
    await waitFor(() => expect(titles()).toEqual([ROTATE.title, ARCHIVE.title, SPIKE.title]));
    expect(globalThis.alert).toHaveBeenCalledWith(expect.stringContaining("Todoist is down"));

    // A close that succeeds keeps the row gone.
    routes[`POST /api/todo/${PROJECT}/tasks/t2/close`] = () => new Response(null, { status: 204 });
    fireEvent.click(within(row(ARCHIVE.title)).getByTestId("todo-close"));
    await waitFor(() => expect(calls(`POST /api/todo/${PROJECT}/tasks/t2/close`)).toHaveLength(2));
    await new Promise((r) => setTimeout(r, 0));
    expect(titles()).toEqual([ROTATE.title, SPIKE.title]);
    expect(globalThis.alert).toHaveBeenCalledTimes(1);
  });

  it("Close lowers the tab count and a failed close restores it", async () => {
    function TabsWithTodo() {
      const todoCount = useTodoCount(PROJECT);
      const { tabs } = useProjectTabs({ projectName: PROJECT, section: "todo", hasRepos: false, todoCount });
      return <ProjectTabsBar tabs={tabs} onToggleSearch={() => {}} />;
    }
    let settle!: (r: Response) => void;
    routes[`POST /api/todo/${PROJECT}/tasks/t2/close`] = () => new Promise<Response>((r) => (settle = r));
    render(
      <MemoryRouter>
        <TabsWithTodo />
        <TodoTab projectName={PROJECT} />
      </MemoryRouter>,
    );
    await screen.findAllByTestId("todo-row");
    const count = () => {
      const link = screen.getByTestId("project-tabs-bar").querySelector(`a[href="/project/${PROJECT}/todo"]`)!;
      return within(link as HTMLElement).queryByTestId("tab-count")?.textContent;
    };
    await waitFor(() => expect(count()).toBe("3"));

    fireEvent.click(within(row(ARCHIVE.title)).getByTestId("todo-close"));
    await waitFor(() => expect(count()).toBe("2"));

    settle(json({ error: "Todoist is down" }, 502));
    await waitFor(() => expect(count()).toBe("3"));
    expect(titles()).toHaveLength(3);
  });

  it("Open links to the task in a new tab", async () => {
    render(<TodoTab projectName={PROJECT} />);
    await screen.findAllByTestId("todo-row");
    const open = within(row(ROTATE.title)).getByTestId("todo-open");
    expect(open.tagName).toBe("A");
    expect(open.getAttribute("href")).toBe(ROTATE.url);
    expect(open.getAttribute("target")).toBe("_blank");
    expect(open.getAttribute("rel")).toBe("noopener");
  });

  it("comment toggle loads once and collapses", async () => {
    routes[`GET /api/todo/${PROJECT}/tasks/t1/comments`] = () =>
      json([
        { author: "Greg", postedAt: "2026-12-14T09:30:00Z", content: "The key is also in opencode.json" },
        { postedAt: "2026-12-15T10:00:00Z", content: "Rotated already?" },
      ]);
    render(<TodoTab projectName={PROJECT} />);
    await screen.findAllByTestId("todo-row");

    // N = 0 shows no toggle.
    expect(within(row(ARCHIVE.title)).queryByTestId("todo-comments-toggle")).toBeNull();

    const toggle = within(row(ROTATE.title)).getByTestId("todo-comments-toggle");
    expect(toggle.textContent).toBe("💬 2");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(within(row(ROTATE.title)).queryByTestId("todo-comments")).toBeNull();

    fireEvent.click(toggle);
    const list = await within(row(ROTATE.title)).findByTestId("todo-comments");
    await waitFor(() => expect(within(list).getAllByTestId("todo-comment")).toHaveLength(2));
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    const [first, second] = within(list).getAllByTestId("todo-comment");
    expect(within(first!).getByTestId("todo-comment-author").textContent).toBe("Greg");
    expect(within(first!).getByTestId("todo-comment-time").getAttribute("dateTime")).toBe("2026-12-14T09:30:00Z");
    expect(within(first!).getByTestId("todo-comment-content").textContent).toBe("The key is also in opencode.json");
    // No author: omitted, not "undefined" or a placeholder.
    expect(within(second!).queryByTestId("todo-comment-author")).toBeNull();
    expect(within(second!).getByTestId("todo-comment-content").textContent).toBe("Rotated already?");
    // Read-only: no inputs or buttons inside the list.
    expect(list.querySelectorAll("input, textarea, button")).toHaveLength(0);

    fireEvent.click(toggle);
    expect(within(row(ROTATE.title)).queryByTestId("todo-comments")).toBeNull();
    expect(toggle.getAttribute("aria-expanded")).toBe("false");

    fireEvent.click(toggle);
    expect(await within(row(ROTATE.title)).findByTestId("todo-comments")).toBeTruthy();
    expect(calls(`GET /api/todo/${PROJECT}/tasks/t1/comments`)).toHaveLength(1);
  });
});
