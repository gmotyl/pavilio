import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useLayoutEffect, type ReactElement } from "react";
import { cleanup, fireEvent, render as renderUi, screen, waitFor, within } from "@testing-library/react";
import { queryWrapper } from "../../../test-support/queryWrapper";
import { MemoryRouter } from "react-router-dom";
import type { TerminalLauncher } from "../../../preferences/declarations";
import { resolveRunLoop } from "../../agents/launcherRunLoop";
import { TodoTab } from "../TodoTab";
import { taskRunLine, todoRunObjective } from "../runPrompt";
import { BLOCKED_TEXT, type ProjectLauncher } from "../useProjectLauncher";
import { useTodoCount, type TodoListResponse, type TodoTask } from "../useTodoList";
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

/** Every render gets a fresh query cache, as the panel's one cache would hold. */
const render = (ui: ReactElement) => renderUi(ui, { wrapper: queryWrapper().wrapper });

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
    recurring: false,
    priority: 4,
    commentCount: 0,
    section: "workspace",
    labels: [],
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
    // Gone before the server answers (the cache notifies on the next tick).
    await waitFor(() => expect(titles()).toEqual([ROTATE.title, SPIKE.title]));
    expect(calls(`POST /api/todo/${PROJECT}/tasks/t2/close`)).toHaveLength(1);

    settle(json({ error: "Todoist is down" }, 502));
    // Back in its place, with the reason.
    await waitFor(() => expect(titles()).toEqual([ROTATE.title, ARCHIVE.title, SPIKE.title]));
    expect(globalThis.alert).toHaveBeenCalledWith(expect.stringContaining("Todoist is down"));

    // A close that succeeds keeps the row gone; the server stops listing it, and the settle-time
    // refetch reads that.
    routes[`POST /api/todo/${PROJECT}/tasks/t2/close`] = () => {
      routes[`GET /api/todo/${PROJECT}`] = () => json(ok([ROTATE, SPIKE]));
      return new Response(null, { status: 204 });
    };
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

  it("a failed launch shows the run error line", async () => {
    launch.mockImplementationOnce(async () => {
      throw new Error("no free terminal");
    });
    render(<TodoTab projectName={PROJECT} />);
    await screen.findAllByTestId("todo-row");
    expect(screen.queryByTestId("todo-run-error")).toBeNull();

    fireEvent.click(within(row(ROTATE.title)).getByTestId("todo-run"));
    const line = await screen.findByTestId("todo-run-error");
    expect(line.textContent).toBe("Could not start the run: no free terminal");
    expect(line.getAttribute("role")).toBe("alert");
  });

  it("a close pending on one project that fails after a switch does not land in the next project's list", async () => {
    // Fresh project names: the tab count store is module-wide.
    const A = "switch-close-a";
    const B = "switch-close-b";
    let settle!: (r: Response) => void;
    routes[`GET /api/todo/${A}`] = () => json(ok([ROTATE, ARCHIVE]));
    routes[`GET /api/todo/${B}`] = () => json(ok([SPIKE]));
    routes[`POST /api/todo/${A}/tasks/t2/close`] = () => new Promise<Response>((r) => (settle = r));
    const { rerender } = render(<TodoTab projectName={A} />);
    await screen.findAllByTestId("todo-row");

    fireEvent.click(within(row(ARCHIVE.title)).getByTestId("todo-close"));
    await waitFor(() => expect(calls(`POST /api/todo/${A}/tasks/t2/close`)).toHaveLength(1));

    rerender(<TodoTab projectName={B} />);
    await waitFor(() => expect(titles()).toEqual([SPIKE.title]));

    settle(json({ error: "Todoist is down" }, 502));
    await waitFor(() => expect(globalThis.alert).toHaveBeenCalledWith(expect.stringContaining("Todoist is down")));
    await new Promise((r) => setTimeout(r, 0));
    expect(titles()).toEqual([SPIKE.title]);
  });

  it("a close pending across a switch away and back still removes the row and lowers the count", async () => {
    const A = "switch-back-a";
    const B = "switch-back-b";
    function TabsWithTodo({ project }: { project: string }) {
      const todoCount = useTodoCount(project);
      const { tabs } = useProjectTabs({ projectName: project, section: "todo", hasRepos: false, todoCount });
      return <ProjectTabsBar tabs={tabs} onToggleSearch={() => {}} />;
    }
    function View({ project }: { project: string }) {
      return (
        <MemoryRouter>
          <TabsWithTodo project={project} />
          <TodoTab projectName={project} />
        </MemoryRouter>
      );
    }
    let settle!: (r: Response) => void;
    // Todoist still lists the task until the close goes through.
    routes[`GET /api/todo/${A}`] = () => json(ok([ROTATE, ARCHIVE, SPIKE]));
    routes[`GET /api/todo/${B}`] = () => json(ok([SPIKE]));
    routes[`POST /api/todo/${A}/tasks/t2/close`] = () => new Promise<Response>((r) => (settle = r));
    const countOf = (project: string) => {
      const link = screen.getByTestId("project-tabs-bar").querySelector(`a[href="/project/${project}/todo"]`)!;
      return within(link as HTMLElement).queryByTestId("tab-count")?.textContent;
    };
    const { rerender } = render(<View project={A} />);
    await waitFor(() => expect(countOf(A)).toBe("3"));

    fireEvent.click(within(row(ARCHIVE.title)).getByTestId("todo-close"));
    await waitFor(() => expect(calls(`POST /api/todo/${A}/tasks/t2/close`)).toHaveLength(1));

    rerender(<View project={B} />);
    await waitFor(() => expect(titles()).toEqual([SPIKE.title]));

    // Back on A: its new GET still carries the task while the close is pending.
    rerender(<View project={A} />);
    await waitFor(() => expect(calls(`GET /api/todo/${A}`)).toHaveLength(2));
    await screen.findAllByTestId("todo-row");

    // The close goes through: from now on Todoist no longer lists the task.
    routes[`GET /api/todo/${A}`] = () => json(ok([ROTATE, SPIKE]));
    settle(new Response(null, { status: 204 }));
    await waitFor(() => expect(titles()).toEqual([ROTATE.title, SPIKE.title]));
    await waitFor(() => expect(countOf(A)).toBe("2"));
    expect(globalThis.alert).not.toHaveBeenCalled();
  });

  it("after a project switch the tab never shows the previous project's count", async () => {
    const A = "switch-count-a";
    const B = "switch-count-b";
    function TabsWithTodo({ project }: { project: string }) {
      const todoCount = useTodoCount(project);
      const { tabs } = useProjectTabs({ projectName: project, section: "todo", hasRepos: false, todoCount });
      return <ProjectTabsBar tabs={tabs} onToggleSearch={() => {}} />;
    }
    function View({ project }: { project: string }) {
      return (
        <MemoryRouter>
          <TabsWithTodo project={project} />
          <TodoTab projectName={project} />
        </MemoryRouter>
      );
    }
    let answerB!: (r: Response) => void;
    routes[`GET /api/todo/${A}`] = () => json(ok([ROTATE, ARCHIVE, SPIKE]));
    routes[`GET /api/todo/${B}`] = () => new Promise<Response>((r) => (answerB = r));
    const countOf = (project: string) => {
      const link = screen.getByTestId("project-tabs-bar").querySelector(`a[href="/project/${project}/todo"]`)!;
      return within(link as HTMLElement).queryByTestId("tab-count")?.textContent;
    };
    const { rerender } = render(<View project={A} />);
    await waitFor(() => expect(countOf(A)).toBe("3"));

    rerender(<View project={B} />);
    // B's list is still loading: no count yet, and never A's.
    expect(countOf(B)).toBeUndefined();
    await waitFor(() => expect(calls(`GET /api/todo/${B}`)).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 0));
    expect(countOf(B)).toBeUndefined();

    answerB(json(ok([SPIKE])));
    await waitFor(() => expect(countOf(B)).toBe("1"));
  });

  it("a refresh that started before a close succeeded does not bring the closed row back", async () => {
    const P = "stale-refresh";
    function TabsWithTodo() {
      const todoCount = useTodoCount(P);
      const { tabs } = useProjectTabs({ projectName: P, section: "todo", hasRepos: false, todoCount });
      return <ProjectTabsBar tabs={tabs} onToggleSearch={() => {}} />;
    }
    // Each GET after the first waits for the test to answer it, in order.
    const answers: Array<(r: Response) => void> = [];
    let gets = 0;
    routes[`GET /api/todo/${P}`] = () => {
      gets += 1;
      if (gets === 1) return json(ok([ROTATE, ARCHIVE, SPIKE]));
      return new Promise<Response>((r) => answers.push(r));
    };
    routes[`POST /api/todo/${P}/tasks/t2/close`] = () => new Response(null, { status: 204 });
    render(
      <MemoryRouter>
        <TabsWithTodo />
        <TodoTab projectName={P} />
      </MemoryRouter>,
    );
    await screen.findAllByTestId("todo-row");
    const count = () => {
      const link = screen.getByTestId("project-tabs-bar").querySelector(`a[href="/project/${P}/todo"]`)!;
      return within(link as HTMLElement).queryByTestId("tab-count")?.textContent;
    };
    await waitFor(() => expect(count()).toBe("3"));

    // The refresh goes out first and stays in flight.
    fireEvent.click(screen.getByTestId("todo-refresh"));
    await waitFor(() => expect(gets).toBe(2));

    // The close succeeds while it is in flight.
    fireEvent.click(within(row(ARCHIVE.title)).getByTestId("todo-close"));
    await waitFor(() => expect(calls(`POST /api/todo/${P}/tasks/t2/close`)).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 0));
    expect(count()).toBe("2");

    // The stale refresh answers with the task it read before the close; the refetch the close
    // settled with reads the list without it.
    answers[0]!(json(ok([ROTATE, ARCHIVE, SPIKE])));
    await waitFor(() => expect(gets).toBe(3));
    await new Promise((r) => setTimeout(r, 0));
    expect(titles()).toEqual([ROTATE.title, SPIKE.title]);
    answers[1]!(json(ok([ROTATE, SPIKE])));
    await waitFor(() => expect((screen.getByTestId("todo-refresh") as HTMLButtonElement).disabled).toBe(false));
    expect(titles()).toEqual([ROTATE.title, SPIKE.title]);
    expect(count()).toBe("2");
  });

  it("the first render after a project switch shows none of the previous project's rows", async () => {
    const A = "first-render-a";
    const B = "first-render-b";
    routes[`GET /api/todo/${A}`] = () => json(ok([ROTATE, ARCHIVE]));
    routes[`GET /api/todo/${B}`] = () => new Promise<Response>(() => {});
    // Runs in the commit, before passive effects: it sees exactly what the first render put on screen.
    const seen: Array<{ project: string; rows: number; runs: number }> = [];
    function Probe({ project }: { project: string }) {
      useLayoutEffect(() => {
        seen.push({
          project,
          rows: screen.queryAllByTestId("todo-row").length,
          runs: screen.queryAllByTestId("todo-run").length,
        });
      });
      return null;
    }
    function View({ project }: { project: string }) {
      return (
        <>
          <TodoTab projectName={project} />
          <Probe project={project} />
        </>
      );
    }
    const { rerender } = render(<View project={A} />);
    await screen.findAllByTestId("todo-row");

    rerender(<View project={B} />);
    const onB = seen.filter((s) => s.project === B);
    expect(onB.length).toBeGreaterThan(0);
    expect(onB.every((s) => s.rows === 0 && s.runs === 0)).toBe(true);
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

  it("offers the comment toggle at N = 0, since Todoist's count can be 0 with comments present", async () => {
    // Seen live: note_count 0 while /comments returned two.
    routes[`GET /api/todo/${PROJECT}/tasks/t2/comments`] = () =>
      json([{ postedAt: "2026-12-15T10:00:00Z", content: "Hidden by the count" }]);
    routes[`GET /api/todo/${PROJECT}/tasks/t3/comments`] = () => json([]);
    render(<TodoTab projectName={PROJECT} />);
    await screen.findAllByTestId("todo-row");

    const toggle = within(row(ARCHIVE.title)).getByTestId("todo-comments-toggle");
    // No number when the count is 0.
    expect(toggle.textContent).toBe("💬");
    fireEvent.click(toggle);
    const list = await within(row(ARCHIVE.title)).findByTestId("todo-comments");
    await waitFor(() =>
      expect(within(list).getByTestId("todo-comment-content").textContent).toBe("Hidden by the count"),
    );

    fireEvent.click(within(row(SPIKE.title)).getByTestId("todo-comments-toggle"));
    const empty = await within(row(SPIKE.title)).findByTestId("todo-comments");
    await waitFor(() => expect(empty.textContent).toBe("No comments."));
  });
});
